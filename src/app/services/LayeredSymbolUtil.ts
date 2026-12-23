import * as core from '@spyglassmc/core'

export class LayeredSymbolUtil extends core.SymbolUtil {
	private readonly layeredGlobal: core.SymbolTable

	public constructor(base: core.SymbolTable) {
		const overlay: core.SymbolTable = Object.create(null)
		super(overlay)
		this.layeredGlobal = createLayeredTable(base, overlay)
	}

	public override get global() {
		return this.layeredGlobal
	}

	public override lookup(category: string, path: readonly string[], node?: core.AstNode): core.LookupResult {
		while (node) {
			if (node.locals) {
				const result = core.SymbolUtil.lookupTable(node.locals, category, path)
				if (result.symbol) {
					return result
				}
			}
			node = node.parent
		}
		return core.SymbolUtil.lookupTable(this.layeredGlobal, category, path)
	}
}

function createLayeredTable(base: core.SymbolTable, overlay: core.SymbolTable): core.SymbolTable {
	const maps = new Map<string, core.SymbolMap>()
	return new Proxy(overlay, {
		get(target, property, receiver) {
			if (typeof property !== 'string') {
				return Reflect.get(target, property, receiver)
			}
			const baseMap = base[property]
			const overlayMap = target[property]
			if (!baseMap && !overlayMap) {
				return undefined
			}
			let map = maps.get(property)
			if (!map) {
				const writableMap = overlayMap ?? Object.create(null) as core.SymbolMap
				target[property] = writableMap
				map = createLayeredMap(baseMap, writableMap)
				maps.set(property, map)
			}
			return map
		},
		set(target, property, value, receiver) {
			if (typeof property === 'string') {
				maps.delete(property)
			}
			return Reflect.set(target, property, value, receiver)
		},
		has(target, property) {
			return Reflect.has(target, property) || Reflect.has(base, property)
		},
		ownKeys(target) {
			return uniqueKeys(target, base)
		},
		getOwnPropertyDescriptor(target, property) {
			return Reflect.getOwnPropertyDescriptor(target, property)
				?? (Reflect.has(base, property) ? enumerableDescriptor : undefined)
		},
	})
}

function createLayeredMap(
	base: core.SymbolMap | undefined,
	overlay: core.SymbolMap,
	parentSymbol?: core.Symbol,
): core.SymbolMap {
	const layered: core.SymbolMap = new Proxy(overlay, {
		get(target, property, receiver) {
			if (typeof property !== 'string') {
				return Reflect.get(target, property, receiver)
			}
			const existing = target[property]
			if (existing) {
				return existing
			}
			const baseSymbol = base?.[property]
			if (!baseSymbol) {
				return undefined
			}
			const symbol = cloneSymbol(baseSymbol, layered, parentSymbol)
			target[property] = symbol
			return symbol
		},
		has(target, property) {
			return Reflect.has(target, property) || !!base && Reflect.has(base, property)
		},
		ownKeys(target) {
			return uniqueKeys(target, base)
		},
		getOwnPropertyDescriptor(target, property) {
			return Reflect.getOwnPropertyDescriptor(target, property)
				?? (!!base && Reflect.has(base, property) ? enumerableDescriptor : undefined)
		},
	})

	return layered
}

function cloneSymbol(base: core.Symbol, parentMap: core.SymbolMap, parent?: core.Symbol): core.Symbol {
	const symbol: core.Symbol = {
		...base,
		parentMap,
		...(parent ? { parentSymbol: parent } : {}),
		...(base.relations ? { relations: { ...base.relations } } : {}),
		...(base.visibilityRestriction ? { visibilityRestriction: [...base.visibilityRestriction] } : {}),
	}
	if (!parent) {
		delete symbol.parentSymbol
	}
	for (const type of core.SymbolUsageTypes) {
		const locations = base[type]
		if (locations) {
			symbol[type] = [...locations]
		}
	}
	if (base.members) {
		symbol.members = createLayeredMap(base.members, Object.create(null) as core.SymbolMap, symbol)
	}
	return symbol
}

function uniqueKeys(first: object, second?: object): (string | symbol)[] {
	return [...new Set([
		...Reflect.ownKeys(first),
		...second ? Reflect.ownKeys(second) : [],
	])]
}

const enumerableDescriptor: PropertyDescriptor = {
	configurable: true,
	enumerable: true,
	writable: true,
}
