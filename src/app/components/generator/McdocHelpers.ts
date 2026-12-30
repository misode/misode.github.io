import * as core from '@spyglassmc/core'
import type { JsonNode, JsonPairNode } from '@spyglassmc/json'
import { JsonArrayNode, JsonObjectNode, JsonStringNode } from '@spyglassmc/json'
import { JsonStringOptions } from '@spyglassmc/json/lib/parser/string.js'
import type { Attributes, AttributeValue, ListType, LongType, McdocType, NumericType, PrimitiveArrayType, TupleType, UnionType } from '@spyglassmc/mcdoc'
import { NumericRange, RangeKind } from '@spyglassmc/mcdoc'
import { McdocCheckerContext, simplify, type SimplifiedMcdocType, type SimplifiedMcdocTypeNoUnion, type SimplifiedStructType, type SimplifiedStructTypePairField, type SimplifyValueNode } from '@spyglassmc/mcdoc/lib/runtime/checker/index.js'
import config from '../../Config.js'
import type { VersionId } from '../../services/Versions.js'
import { checkVersion } from '../../services/Versions.js'
import { randomInt, randomSeed } from '../../Utils.js'

export function getRootType(id: string): McdocType {
	if (id === 'pack_mcmeta') {
		return { kind: 'reference', path: '::java::pack::Pack' }
	}
	if (id === 'text_component' ) {
		return { kind: 'reference', path: '::java::util::text::Text' }
	}
	if (id.startsWith('tag/')) {
		const attribute: AttributeValue = {
			kind: 'tree',
			values: {
				registry: { kind: 'literal', value: { kind: 'string', value: id.slice(4) } },
				tags: { kind: 'literal', value: { kind: 'string', value: 'allowed' } },
			},
		}
		return {
			kind: 'concrete',
			child: { kind: 'reference', path: '::java::data::tag::Tag' },
			typeArgs: [{ kind: 'string', attributes: [{ name: 'id', value: attribute }] }],
		}
	}
	return {
		kind: 'dispatcher',
		registry: 'minecraft:resource',
		parallelIndices: [{ kind: 'static', value: id }],
	}
}

export function getRootDefault(id: string, ctx: core.CheckerContext) {
	const type = simplifyType(getRootType(id), ctx)
	return getDefault(type, core.Range.create(0), ctx)
}

export interface SimplifyNodeContext {
	key?: JsonStringNode
	parent?: JsonObjectNode
	node?: JsonNode
}

export function getDefault(type: SimplifiedMcdocType, range: core.Range, ctx: core.CheckerContext, simplifyContext: SimplifyNodeContext = {}): JsonNode {
	const suggestValue = type.attributes?.find(a => a.name === 'suggest')?.value
	if (suggestValue && suggestValue.kind != 'tree') {
		return getDefault(simplifyType(suggestValue, ctx, simplifyContext), range, ctx, simplifyContext)
	}
	if (type.kind === 'string') {
		return JsonStringNode.mock(range)
	}
	if (type.kind === 'boolean') {
		return { type: 'json:boolean', range, value: false }
	}
	if (isNumericType(type)) {
		let num: number | bigint
		if (type.kind === 'long') {
			num = BigInt(0)
			if (type.valueRange) {
				if (NumericRange.isInRange(type.valueRange, BigInt(0))) {
					num = BigInt(0)
				} else if (NumericRange.isInRange(type.valueRange, BigInt(1))) {
					num = BigInt(1)
				} else if (type.valueRange.min && type.valueRange.min > BigInt(0)) {
					num = type.valueRange.min
					if (RangeKind.isLeftExclusive(type.valueRange.kind)) {
						num += BigInt(1)
					}
				}
			}
		} else {
			num = 0
			if (type.valueRange) {
				// Best effort. First try 0 or 1, else set to the lowest bound
				if (NumericRange.isInRange(type.valueRange, 0)) {
					num = 0
				} else if (NumericRange.isInRange(type.valueRange, 1)) {
					num = 1
				} else if (type.valueRange.min && type.valueRange.min > 0) {
					num = type.valueRange.min
					if (RangeKind.isLeftExclusive(type.valueRange.kind)) {
						// Assume that left exclusive ranges are longer than 1
						num += 1
					}
				}
			}
		}
		if (type.attributes?.some(a => a.name === 'pack_format')) {
			// Set to the latest pack format
			const release = ctx.project['loadedVersion']
			const version = config.versions.find(v => v.ref === release || v.id === release)
			if (version) {
				num = type.kind === 'long' ? BigInt(version.pack_format) : version.pack_format
			}
		}
		if (type.attributes?.some(a => a.name === 'random')) {
			// Generate random number
			if (type.kind === 'long') {
				num = randomSeed()
			} else {
				num = randomInt()
			}
		}
		const value: core.LongNode | core.FloatNode = typeof num === 'bigint' || Number.isInteger(num)
			? { type: 'long', range, value: typeof num === 'number' ? BigInt(num) : num }
			: { type: 'float', range, value: num }
		return { type: 'json:number', range, value, children: [value] }
	}
	if (type.kind === 'struct' || type.kind === 'any' || type.kind === 'unsafe') {
		const object = JsonObjectNode.mock(range)
		if (type.kind === 'struct') {
			for (const field of type.fields) {
				if (field.kind === 'pair' && !field.optional && (typeof field.key === 'string' || field.key.kind === 'literal')) {
					const key: JsonStringNode = {
						type: 'json:string',
						range,
						options: JsonStringOptions,
						value: typeof field.key === 'string' ? field.key : field.key.value.value.toString(),
						valueMap: [{ inner: core.Range.create(0), outer: core.Range.create(range.start) }],
					}
					const value = getDefault(simplifyType(field.type, ctx, { key, parent: object }), range, ctx, { key, parent: object })
					if (key.value === 'rolls' && value.type === 'json:number' && value.value.type === 'long' && value.value.value === BigInt(0)) {
						value.value.value = BigInt(1)
					}
					const pair: JsonPairNode = {
						type: 'pair',
						range,
						key: key,
						value: value,
						children: [key, value],
					}
					key.parent = pair
					value.parent = pair
					object.children.push(pair)
					pair.parent = object
				}
			}
		}
		return object
	}
	if (isListOrArray(type)) {
		const array = JsonArrayNode.mock(range)
		const minLength = type.lengthRange?.min ?? 0
		if (minLength > 0) {
			for (let i = 0; i < minLength; i += 1) {
				const child = getDefault(simplifyType(getItemType(type), ctx), range, ctx)
				const itemNode: core.ItemNode<JsonNode> = {
					type: 'item',
					range,
					children: [child],
					value: child,
				}
				child.parent = itemNode
				array.children.push(itemNode)
				itemNode.parent = array
			}
		}
		return array
	}
	if (type.kind === 'tuple') {
		return {
			type: 'json:array',
			range,
			children: type.items.map(item => {
				const valueNode = getDefault(simplifyType(item, ctx), range, ctx)
				const itemNode: core.ItemNode<JsonNode> = {
					type: 'item',
					range,
					children: [valueNode],
					value: valueNode,
				}
				valueNode.parent = itemNode
				return itemNode
			}),
		}
	}
	if (type.kind === 'union') {
		if (type.members.length === 0) {
			return { type: 'json:null', range }
		}
		return getDefault(type.members[0], range, ctx)
	}
	if (type.kind === 'enum') {
		return getDefault({ kind: 'literal', value: { kind: type.enumKind ?? 'string', value: type.values[0].value } as any }, range, ctx)
	}
	if (type.kind === 'literal') {
		if (type.value.kind === 'string') {
			return { type: 'json:string', range, options: JsonStringOptions, value: type.value.value, valueMap: [{ inner: core.Range.create(0), outer: core.Range.create(range.start) }] }
		}
		if (type.value.kind === 'boolean') {
			return { type: 'json:boolean', range, value: type.value.value }
		}
		const value: core.FloatNode | core.LongNode = type.value.kind === 'float' || type.value.kind === 'double'
			? { type: 'float', range, value: type.value.value }
			: { type: 'long', range, value: BigInt(type.value.value) }
		return { type: 'json:number', range, value, children: [value] }
	}
	return { type: 'json:null', range }
}

export function getChange(type: SimplifiedMcdocTypeNoUnion, oldType: SimplifiedMcdocTypeNoUnion, oldNode: JsonNode, ctx: core.CheckerContext): JsonNode {
	const node = getDefault(type, oldNode.range, ctx)
	if (JsonArrayNode.is(node) && isListOrArray(type)) {
		// From X to [X]
		const newItemType = simplifyType(getItemType(type), ctx)
		const possibleItemTypes = newItemType.kind === 'union' ? newItemType.members : [newItemType]
		for (const possibleType of possibleItemTypes) {
			if (quickEqualTypes(oldType, possibleType)) {
				const newItem: core.ItemNode<JsonNode> = {
					type: 'item',
					range: node.range,
					children: [oldNode],
					value: oldNode,
					parent: node,
				}
				oldNode.parent = newItem
				node.children.splice(0, node.children.length, newItem)
				return node
			}
		}
	}
	if (JsonArrayNode.is(oldNode) && isListOrArray(oldType)) {
		// From [X] to X
		const oldItemType = simplifyType(getItemType(oldType), ctx)
		if (oldItemType.kind !== 'union' && quickEqualTypes(type, oldItemType)) {
			const oldItem = oldNode.children[0]
			if (oldItem?.value) {
				return oldItem.value
			}
		}
	}
	if (JsonObjectNode.is(node) && type.kind === 'struct') {
		// From X to {k: X}
		for (const field of type.fields) {
			const fieldKey = field.key
			if (field.optional || fieldKey.kind !== 'literal') {
				continue
			}
			const fieldType = simplifyType(field.type, ctx)
			if (fieldType.kind !== 'union' && quickEqualTypes(fieldType, oldType)) {
				const index = node.children.findIndex(pair => pair.key?.value === fieldKey.value.value.toString())
				if (index !== -1) {
					node.children.splice(index, 1)
				}
				const key: JsonStringNode = {
					type: 'json:string',
					range: node.range,
					options: JsonStringOptions,
					value: typeof field.key === 'string' ? field.key : fieldKey.value.value.toString(),
					valueMap: [{ inner: core.Range.create(0), outer: core.Range.create(node.range.start) }],
				}
				const pair: JsonPairNode = {
					type: 'pair',
					range: node.range,
					key,
					value: oldNode,
					children: [oldNode],
				}
				key.parent = pair
				oldNode.parent = pair
				node.children.push(pair)
				pair.parent = node
				return node
			}
		}
	}
	if (JsonObjectNode.is(oldNode) && oldType.kind === 'struct') {
		// From {k: X} to X
		for (const oldField of oldType.fields) {
			const oldFieldKey = oldField.key
			if (oldFieldKey.kind !== 'literal') {
				continue
			}
			const oldFieldType = simplifyType(oldField.type, ctx)
			if (oldFieldType.kind !== 'union' && quickEqualTypes(oldFieldType, type)) {
				const oldPair = oldNode.children.find(pair => pair.key?.value === oldFieldKey.value.value.toString())
				if (oldPair?.value) {
					return oldPair.value
				}
			}
		}
	}
	return node
}

export function isNumericType(type: McdocType): type is NumericType | LongType {
	return type.kind === 'byte' || type.kind === 'short' || type.kind === 'int' || type.kind === 'long' || type.kind === 'float' || type.kind === 'double'
}

export function isListOrArray(type: McdocType): type is ListType | PrimitiveArrayType {
	return type.kind === 'list' || type.kind === 'byte_array' || type.kind === 'int_array' || type.kind === 'long_array'
}

export function getItemType(type: ListType | PrimitiveArrayType): McdocType {
	return type.kind === 'list' ? type.item
		: type.kind === 'byte_array' ? { kind: 'byte' }
			: type.kind === 'int_array' ? { kind: 'int' }
				: type.kind === 'long_array' ? { kind: 'long' }
					: { kind: 'any' }
}

export function isFixedList<T extends ListType | PrimitiveArrayType>(type: T): type is T & { lengthRange: NumericRange } {
	return type.lengthRange?.min !== undefined && type.lengthRange.min === type.lengthRange.max
}

export function isInlineTuple(type: TupleType) {
	return type.items.length <= 4 && type.items.every(isNumericType)
}

export function formatIdentifier(id: string, attributes?: Attributes): string {
	if (id.startsWith('!')) {
		return '! ' + formatIdentifier(id.substring(1), attributes)
	}
	const isStarred = attributes?.some(a => a.name === 'starred')
	let text = id
	const namespace = id.match(/[a-z._-]*:/g)
	if (namespace) {
		text = text.replace(namespace[0], '')
		if (namespace[0] !== "minecraft:") {
			let mod = namespace[0].replaceAll('_', ' ').replaceAll(':', '')
				.replaceAll(/ [a-z]/g, m => m.charAt(0) + ' ' + m.substring(1).toUpperCase())
			text += ` (${mod.charAt(0).toUpperCase() + mod.substring(1)})`
		}
	}
	text = text.replaceAll('_', ' ')
		.replace(/[a-z][A-Z]+/g, m => m.charAt(0) + ' ' + m.substring(1).toLowerCase())
	return (isStarred ? '✨ ' : '') + text.charAt(0).toUpperCase() + text.substring(1)
}

export function getCategory(type: McdocType): string | undefined {
	if (type.kind === 'reference' && type.path) {
		switch (type.path) {
			case '::java::data::loot::LootPool':
			case '::java::data::worldgen::dimension::Dimension':
			case '::java::data::worldgen::surface_rule::SurfaceRule':
			case '::java::data::worldgen::template_pool::WeightedElement':
				return 'pool'
			case '::java::data::loot::LootCondition':
			case '::java::data::advancement::AdvancementCriterion':
			case '::java::data::worldgen::dimension::biome_source::BiomeSource':
			case '::java::data::worldgen::processor_list::ProcessorRule':
			case '::java::data::worldgen::feature::placement::PlacementModifier':
				return 'predicate'
			case '::java::data::loot::LootFunction':
			case '::java::data::worldgen::density_function::CubicSpline':
			case '::java::data::worldgen::processor_list::Processor':
				return 'function'
		}
	} else if (type.kind === 'union') {
		return type.members.map(m => getCategory(m)).find(c => c)
	}
	return undefined
}

const selectRegistries = new Set([
	'block_predicate_type',
	'chunk_status',
	'consume_effect_type',
	'context_float_provider_type',
	'context_int_provider_type',
	'creative_mode_tab',
	'data_component_predicate_type',
	'data_component_type',
	'dialog_action_type',
	'dialog_body_type',
	'dialog_type',
	'enchantment_effect_component_type',
	'enchantment_entity_effect_type',
	'enchantment_level_based_value_type',
	'enchantment_location_based_effect_type',
	'enchantment_provider_type',
	'enchantment_value_effect_type',
	'entity_sub_predicate_type',
	'float_provider_type',
	'frog_variant',
	'height_provider_type',
	'input_control_type',
	'int_provider_type',
	'item_sub_predicate_type',
	'loot_condition_type',
	'loot_function_type',
	'loot_nbt_provider_type',
	'loot_number_provider_type',
	'loot_pool_entry_type',
	'loot_score_provider_type',
	'map_decoration_type',
	'number_format_type',
	'pos_rule_test',
	'position_source_type',
	'recipe_book_category',
	'recipe_display',
	'recipe_serializer',
	'recipe_type',
	'rule_block_entity_modifier',
	'rule_test',
	'slot_display',
	'slot_source_type',
	'spawn_condition_type',
	'stat_type',
	'test_instance_type',
	'test_environment_definition_type',
	'trigger_type',
	'worldgen/biome_source',
	'worldgen/block_state_provider_type',
	'worldgen/carver_type',
	'worldgen/chunk_generator',
	'worldgen/density_function_type',
	'worldgen/feature_type',
	'worldgen/feature_size_type',
	'worldgen/foliage_placer_type',
	'worldgen/material_condition_type',
	'worldgen/material_rule_type',
	'worldgen/placement_modifier_type',
	'worldgen/pool_alias_binding',
	'worldgen/root_placer_type',
	'worldgen/structure_placement',
	'worldgen/structure_pool_element',
	'worldgen/structure_processor',
	'worldgen/structure_type',
	'worldgen/tree_decorator_type',
	'worldgen/trunk_placer_type',
])

export function isSelectRegistry(registry: string, version: VersionId) {
	if (!checkVersion(version, '26.3') && []) {
		if (['worldgen/carver', 'worldgen/feature', 'worldgen/material_condition', 'worldgen/material_rule'].includes(registry)) {
			return true
		}
	}
	return selectRegistries.has(registry)
}

const defaultCollapsedTypes = new Set([
	'::java::data::worldgen::surface_rule::SurfaceRule',
])

export function isDefaultCollapsedType(type: McdocType) {
	if (type.kind === 'reference' && type.path) {
		return defaultCollapsedTypes.has(type.path)
	}
	return false
}

export function simplifyType(type: McdocType, ctx: core.CheckerContext, { key, parent, node }: SimplifyNodeContext = {}): SimplifiedMcdocType {
	const simplifyNode: SimplifyValueNode<JsonNode | undefined> = {
		entryNode: {
			parent: parent ? {
				entryNode: {
					parent: undefined,
					runtimeKey: undefined,
				},
				node: {
					originalNode: parent,
					inferredType: inferType(parent),
				},
			} : undefined,
			runtimeKey: key ? {
				originalNode: key,
				inferredType: inferType(key),
			} : undefined,
		},
		node: {
			originalNode: node,
			inferredType: node ? inferType(node) : { kind: 'any' },
		},
	}
	const context = McdocCheckerContext.create<JsonNode | undefined>(ctx, {
		allowMissingKeys: false,
		requireCanonical: false,
		getChildren: (node) => {
			if (JsonObjectNode.is(node)) {
				return node.children.filter(kvp => kvp.key).map(kvp => ({
					key: { originalNode: kvp.key!, inferredType: inferType(kvp.key!) },
					possibleValues: kvp.value
						? [{ originalNode: kvp.value, inferredType: inferType(kvp.value) }]
						: [],
				}))
			}
			return []
		},
		reportError: () => {},
		attachTypeInfo: () => {},
		nodeAttacher:  () => {},
		stringAttacher:  () => {},
	})
	const result = simplify(type, { node: simplifyNode, ctx: context })
	return result.typeDef
}

function inferType(node: JsonNode): Exclude<McdocType, UnionType> {
	switch (node.type) {
		case 'json:boolean':
			return { kind: 'literal', value: { kind: 'boolean', value: node.value! } }
		case 'json:number':
			if (node.value.type === 'long') {
				return {
					kind: 'literal',
					value: { kind: 'long', value: node.value.value },
				}
			}
			return {
				kind: 'literal',
				value: { kind: node.value.type, value: node.value.value },
			}
		case 'json:null':
			return { kind: 'any' } // null is always invalid?
		case 'json:string':
			return { kind: 'literal', value: { kind: 'string', value: node.value } }
		case 'json:array':
			return { kind: 'list', item: { kind: 'any' } }
		case 'json:object':
			return { kind: 'struct', fields: [] }
	}
}

export function quickEqualTypes(a: SimplifiedMcdocTypeNoUnion, b: SimplifiedMcdocTypeNoUnion): boolean {
	if (a === b) {
		return true
	}
	if (a.kind !== b.kind) {
		return false
	}
	if (a.kind === 'literal' && b.kind === 'literal') {
		return a.value.kind === b.value.kind && a.value.value === b.value.value
	}
	if (a.kind === 'struct' && b.kind === 'struct') {
		// Compare the first key of both structs
		const keyA = a.fields[0]?.key
		const keyB = b.fields[0]?.key
		return (!keyA && !keyB) || (keyA && keyB && quickEqualTypes(keyA, keyB))
	}
	// Types are of the same kind	
	return true
}

export function cloneJsonNode<N extends JsonNode | JsonPairNode | core.ItemNode<JsonNode>>(node: N): N {
	if (core.PairNode.is<JsonStringNode, JsonNode>(node)) {
		const key = node.key ? cloneJsonNode(node.key) : undefined
		const value = node.value ? cloneJsonNode(node.value) : undefined
		const children = (key && value ? [key, value] : key ? [key] : value ? [value] : []) as [JsonNode]
		const clone: JsonPairNode = { ...node, key, value, children }
		if (key) key.parent = clone
		if (value) value.parent = clone
		return clone as N
	}
	if (core.ItemNode.is<JsonNode>(node) && node.value) {
		const value = cloneJsonNode(node.value)
		const clone: core.ItemNode<JsonNode> = { ...node, value, children: [value] }
		value.parent = clone
		return clone as N
	}
	if (JsonObjectNode.is(node)) {
		const clone: JsonObjectNode = { ...node, children: [] }
		clone.children.push(...node.children.map(child => {
			const childClone = cloneJsonNode(child)
			childClone.parent = clone
			return childClone
		}))
		return clone as N
	}
	if (JsonArrayNode.is(node)) {
		const clone: JsonArrayNode = { ...node, children: [] }
		clone.children.push(...node.children.map(child => {
			const childClone = cloneJsonNode(child)
			childClone.parent = clone
			return childClone
		}))
		return clone as N
	}
	return { ...node }
}

function matchesNodeType(type: SimplifiedMcdocTypeNoUnion, node: JsonNode): boolean {
	switch (type.kind) {
		case 'struct':
			return JsonObjectNode.is(node)
		case 'list':
		case 'byte_array':
		case 'int_array':
		case 'long_array':
		case 'tuple':
			return JsonArrayNode.is(node)
		case 'string':
			return node.type === 'json:string'
		case 'boolean':
			return node.type === 'json:boolean'
		case 'long':
		case 'byte':
		case 'short':
		case 'int':
		case 'float':
		case 'double':
			return node.type === 'json:number'
		case 'literal': {
			const expected = type.value
			if (expected.kind === 'string') {
				return node.type === 'json:string' && node.value === expected.value
			}
			if (expected.kind === 'boolean') {
				return node.type === 'json:boolean' && node.value === expected.value
			}
			if (node.type !== 'json:number') {
				return false
			}
			return String(node.value.value) === String(expected.value)
		}
		case 'enum': {
			const enumKind = type.enumKind ?? 'string'
			if (enumKind === 'string') {
				return node.type === 'json:string' && type.values.some(v => String(v.value) === node.value)
			}
			if (node.type !== 'json:number') {
				return false
			}
			return type.values.some(v => String(v.value) === String(node.value.value))
		}
		default:
			return true
	}
}

function resolveTypeForNode(type: SimplifiedMcdocType, node: JsonNode | undefined): SimplifiedMcdocType {
	if (type.kind !== 'union' || !node) {
		return type
	}
	return type.members.find(member => matchesNodeType(member, node)) ?? type
}

function getLiteralFieldKey(field: SimplifiedStructTypePairField): string | undefined {
	if (typeof field.key === 'string') {
		return field.key
	}
	if (field.key?.kind === 'literal') {
		const value = field.key.value
		if (value.kind === 'string') {
			return value.value
		}
		if (typeof value.value !== 'object') {
			return String(value.value)
		}
	}
	return undefined
}

function getStructFields(type: SimplifiedStructType): Map<string, SimplifiedStructTypePairField> {
	const fields = new Map<string, SimplifiedStructTypePairField>()
	for (const field of type.fields) {
		if (field.kind !== 'pair') {
			continue
		}
		const key = getLiteralFieldKey(field)
		if (key !== undefined) {
			fields.set(key, field)
		}
	}
	return fields
}

export function reconcileEdit(
	type: McdocType,
	ctx: core.CheckerContext,
	oldNode: JsonNode,
	newNode: JsonNode,
) {
	const oldType = simplifyType(type, ctx, { node: oldNode })
	const newType = simplifyType(type, ctx, { node: newNode })
	reconcileTypes(oldType, newType, newNode, oldNode, ctx, { node: oldNode }, { node: newNode })
}

function reconcileTypes(
	oldType: SimplifiedMcdocType,
	newType: SimplifiedMcdocType,
	node: JsonNode,
	oldNode: JsonNode | undefined,
	ctx: core.CheckerContext,
	oldOptions: SimplifyNodeContext,
	newOptions: SimplifyNodeContext,
) {
	const oldResolved = resolveTypeForNode(oldType, oldNode ?? node)
	const newResolved = resolveTypeForNode(newType, node)
	if (JsonObjectNode.is(node)) {
		if (oldResolved.kind === 'struct' && newResolved.kind === 'struct') {
			reconcileStruct(oldResolved, newResolved, node, oldNode, ctx)
		}
		return
	}
	if (!JsonArrayNode.is(node)) {
		return
	}
	if (isListOrArray(oldResolved) && isListOrArray(newResolved)) {
		const oldItemType = getItemType(oldResolved)
		const newItemType = getItemType(newResolved)
		const oldArray = JsonArrayNode.is(oldNode) ? oldNode : undefined
		for (let i = 0; i < node.children.length; i += 1) {
			const item = node.children[i]
			if (!item.value) {
				continue
			}
			const oldItem = oldArray?.children[i]?.value
			const oldItemTypeResolved = simplifyType(oldItemType, ctx, { ...oldOptions, node: oldItem })
			const newItemTypeResolved = simplifyType(newItemType, ctx, { ...newOptions, node: item.value })
			reconcileTypes(oldItemTypeResolved, newItemTypeResolved, item.value, oldItem, ctx, { ...oldOptions, node: oldItem }, { ...newOptions, node: item.value })
		}
	} else if (oldResolved.kind === 'tuple' && newResolved.kind === 'tuple') {
		const oldArray = JsonArrayNode.is(oldNode) ? oldNode : undefined
		const count = Math.min(node.children.length, oldResolved.items.length, newResolved.items.length)
		for (let i = 0; i < count; i += 1) {
			const item = node.children[i]
			const oldItem = oldArray?.children[i]?.value
			if (!item.value) {
				continue
			}
			const oldItemType = simplifyType(oldResolved.items[i], ctx, { ...oldOptions, node: oldItem })
			const newItemType = simplifyType(newResolved.items[i], ctx, { ...newOptions, node: item.value })
			reconcileTypes(oldItemType, newItemType, item.value, oldItem, ctx, { ...oldOptions, node: oldItem }, { ...newOptions, node: item.value })
		}
	}
}

function reconcileStruct(
	oldType: SimplifiedStructType,
	newType: SimplifiedStructType,
	node: JsonObjectNode,
	oldNode: JsonNode | undefined,
	ctx: core.CheckerContext,
) {
	const oldObject = JsonObjectNode.is(oldNode) ? oldNode : undefined
	const oldFields = getStructFields(oldType)
	const newFields = getStructFields(newType)

	for (const pair of [...node.children]) {
		const key = pair.key?.value
		if (key === undefined) {
			continue
		}
		const oldField = oldFields.get(key)
		const newField = newFields.get(key)
		if (oldField && !newField) {
			const index = node.children.indexOf(pair)
			if (index >= 0) {
				// Remove field that is no longer present
				node.children.splice(index, 1)
			}
			continue
		}
		if (!oldField || !newField || !pair.value) {
			continue
		}
		const oldPair = oldObject?.children.find(child => child.key?.value === key)
		const oldChild = oldPair?.value
		const oldFieldType = simplifyType(oldField.type, ctx, {
			key: oldPair?.key,
			parent: oldObject,
			node: oldChild,
		})
		const newFieldType = simplifyType(newField.type, ctx, {
			key: pair.key,
			parent: node,
			node: pair.value,
		})
		const oldOptions = { key: oldPair?.key, parent: oldObject, node: oldChild }
		const newOptions = { key: pair.key, parent: node, node: pair.value }
		reconcileTypes(oldFieldType, newFieldType, pair.value, oldChild, ctx, oldOptions, newOptions)
	}

	const fieldOrder = Array.from(newFields.keys())
	for (const [key, field] of newFields) {
		if (oldFields.has(key) || field.optional) {
			continue
		}
		if (node.children.some(pair => pair.key?.value === key)) {
			continue
		}
		const range = core.Range.create(node.range.end)
		const keyNode: JsonStringNode = {
			type: 'json:string',
			range,
			options: JsonStringOptions,
			value: key,
			valueMap: [{ inner: core.Range.create(key.length), outer: core.Range.create(range.start) }],
		}
		const fieldContext = { key: keyNode, parent: node }
		const value = getDefault(simplifyType(field.type, ctx, fieldContext), range, ctx, fieldContext)
		const pair: JsonPairNode = {
			type: 'pair',
			range,
			key: keyNode,
			value,
			children: [keyNode, value],
		}
		keyNode.parent = pair
		value.parent = pair
		pair.parent = node
		const fieldIndex = fieldOrder.indexOf(key)
		const insertIndex = node.children.findIndex(child => {
			const childIndex = fieldOrder.indexOf(child.key?.value ?? '')
			return childIndex > fieldIndex
		})
		// Add default value of field that wasn't present before
		if (insertIndex === -1) {
			node.children.push(pair)
		} else {
			node.children.splice(insertIndex, 0, pair)
		}
	}
}
