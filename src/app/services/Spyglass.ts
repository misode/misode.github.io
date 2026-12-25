import * as core from '@spyglassmc/core'
import { BrowserExternals } from '@spyglassmc/core/lib/browser.js'
import * as je from '@spyglassmc/java-edition'
import type { ReleaseVersion } from '@spyglassmc/java-edition/lib/dependency/index.js'
import * as json from '@spyglassmc/json'
import * as mcdoc from '@spyglassmc/mcdoc'
import * as nbt from '@spyglassmc/nbt'
import { TextDocument } from 'vscode-languageserver-textdocument'
import type { ConfigGenerator, ConfigVersion } from '../Config.js'
import siteConfig from '../Config.js'
import { genPath } from '../Utils.js'
import type { VanillaMcdocSymbols, VersionMeta } from './DataFetcher.js'
import { fetchBlockStates, fetchRegistries, fetchVanillaMcdoc, fetchVersions, getVersionChecksum } from './DataFetcher.js'
import { IndexedDbFileSystem } from './FileSystem.js'
import { LayeredSymbolUtil } from './LayeredSymbolUtil.js'
import type { VersionId } from './Versions.js'

export const CACHE_URI = 'file:///cache/'
export const ROOT_URI = 'file:///root/'
export const DEPENDENCY_URI = `${ROOT_URI}dependency/`
export const UNSAVED_URI = `${ROOT_URI}unsaved/`
export const PROJECTS_URI = `${ROOT_URI}projects/`
export const DRAFTS_URI = `${ROOT_URI}drafts/`

const INITIAL_DIRS = [ROOT_URI, DEPENDENCY_URI, UNSAVED_URI, PROJECTS_URI, DRAFTS_URI]
const BUILTIN_MCDOC_URI = `${DEPENDENCY_URI}misode/builtin.mcdoc`

const builtinMcdoc = `
use ::java::util::text::Text
use ::java::data::worldgen::dimension::Dimension

dispatch minecraft:resource[text_component] to Text

dispatch minecraft:resource[world] to struct WorldSettings {
	seed: #[random] long,
	/// Defaults to \`true\`.
	generate_features?: boolean,
	/// Defaults to \`false\`.
	bonus_chest?: boolean,
	legacy_custom_options?: string,
	dimensions: struct {
		[#[id="dimension"] string]: Dimension,
	},
}
`

export class SpyglassClient {
	public static readonly FS = new IndexedDbFileSystem()
	public readonly fs = SpyglassClient.FS
	public readonly externals: core.Externals = {
		...BrowserExternals,
		fs: SpyglassClient.FS,
	}

	public async writeProjectFile(projectRoot: string, uri: string, content: string) {
		const root = core.fileUtil.ensureEndingSlash(projectRoot)
		if (!uri.startsWith(root)) {
			throw new Error(`Cannot write project file outside ${root}: ${uri}`)
		}
		await this.fs.writeFile(uri, content)
	}

	public async createService(version: VersionId) {
		return SpyglassService.create(version, this)
	}
}

export interface SpyglassProcessingOptions {
	projectRoot?: string
	dependencyUris?: readonly string[]
}

export class SpyglassService {
	private readonly processingContexts = new WeakMap<core.FileNode<core.AstNode>, core.ProjectData>()

	private constructor (
		public readonly version: VersionId,
		private readonly logger: core.Logger,
		private readonly config: core.Config,
		private readonly meta: core.MetaRegistry,
		private readonly fs: core.FileService,
		private readonly profilers: core.ProfilerFactory,
		private readonly projectContext: Record<string, string>,
		private readonly vanillaSymbols: core.SymbolTable,
		private readonly client: SpyglassClient,
	) {}

	public getCheckerContext(doc?: TextDocument, errors?: core.LanguageError[], node?: core.FileNode<core.AstNode>) {
		if (!doc) {
			doc = TextDocument.create('file:///unknown.json', 'json', 1, '')
		}
		const err = new core.ErrorReporter()
		if (errors) {
			err.errors = errors
		}
		const context = (node && this.processingContexts.get(node))
			?? this.createContext(this.createSymbols(), [ROOT_URI])
		return core.CheckerContext.create(context, { doc, err })
	}

	public async getCheckerContextForFile(uri: string, options?: SpyglassProcessingOptions) {
		const file = await this.processFile(uri, '{}', 1, options)
		return this.getCheckerContext(file.doc, [], file.node)
	}

	public dissectUri(uri: string) {
		return je.binder.dissectUri(uri, this.getCheckerContext(TextDocument.create(uri, 'json', 1, '')))
	}

	public async readFile(uri: string): Promise<string | undefined> {
		try {
			const buffer = await this.client.externals.fs.readFile(uri)
			return new TextDecoder().decode(buffer)
		} catch (e) {
			return undefined
		}
	}

	public async writeFile(uri: string, content: string) {
		await this.client.externals.fs.writeFile(uri, content)
	}

	public async updateFile(file: core.DocAndNode, content: string, options?: SpyglassProcessingOptions) {
		await this.writeFile(file.doc.uri, content)
		return this.processFile(file.doc.uri, content, file.doc.version + 1, options)
	}

	public async renameFile(oldUri: string, newUri: string) {
		const content = await this.readFile(oldUri)
		if (content === undefined) {
			throw new Error(`Cannot rename nonexistent file ${oldUri}`)
		}
		await this.client.externals.fs.writeFile(newUri, content)
		await this.client.externals.fs.rm(oldUri)
	}

	public formatNode(node: json.JsonNode, uri: string) {
		const formatter = this.meta.getFormatter(node.type)
		const doc = TextDocument.create(uri, 'json', 1, '')
		const ctx = core.FormatterContext.create(this.createContext(this.createSymbols(), [ROOT_URI]), { doc, tabSize: 2, insertSpaces: true })
		return formatter(node, ctx)
	}

	public async processFile(uri: string, content: string, version = 1, options: SpyglassProcessingOptions = {}): Promise<core.DocAndNode> {
		const sources = await this.getSources(uri, content, options)
		const roots = this.getRoots(options)
		const symbols = this.createSymbols()
		const inProgress = new Set<string>()
		const boundNodes = new Map<string, core.DocAndNode>()

		const bindSource = async (sourceUri: string): Promise<void> => {
			if (boundNodes.has(sourceUri) || inProgress.has(sourceUri)) {
				return
			}
			const source = sources.get(sourceUri)
			if (source === undefined) {
				return
			}
			inProgress.add(sourceUri)
			try {
				const doc = this.createDocument(sourceUri, source, sourceUri === uri ? version : 1)
				const node = this.parse(doc, context)
				await this.bind(doc, node, context)
				boundNodes.set(sourceUri, { doc, node })
			} finally {
				inProgress.delete(sourceUri)
			}
		}

		const context = this.createContext(symbols, roots, bindSource)
		this.bindUris([...sources.keys()], context)
		for (const sourceUri of [...sources.keys()].sort(this.meta.uriSorter)) {
			await bindSource(sourceUri)
		}
		const current = boundNodes.get(uri)
		if (!current) {
			throw new Error(`Cannot process unsupported file ${uri}`)
		}
		await this.check(current.doc, current.node, context)
		this.processingContexts.set(current.node, context)
		return current
	}

	private createDocument(uri: string, content: string, version: number) {
		const extension = core.fileUtil.extname(uri) ?? '.txt'
		const languageId = this.meta.getLanguageID(extension) ?? extension.slice(1)
		return TextDocument.create(uri, languageId, version, content)
	}

	private parse(doc: TextDocument, context: core.ProjectData): core.FileNode<core.AstNode> {
		const ctx = core.ParserContext.create(context, { doc })
		const parser = ctx.meta.getParserForLanguageId(ctx.doc.languageId)
		if (!parser) {
			return {
				type: 'file',
				range: core.Range.create(0),
				children: [],
				locals: Object.create(null),
				parserErrors: [],
			}
		}
		return core.file(parser)(new core.Source(doc.getText()), ctx)
	}

	private async bind(doc: TextDocument, node: core.FileNode<core.AstNode>, context: core.ProjectData) {
		const binder = this.meta.getBinder(node.type)
		const ctx = core.BinderContext.create(context, { doc })
		await ctx.symbols.contributeAsAsync('binder', async () => {
			await binder(core.StateProxy.create(node), ctx)
			node.binderErrors = ctx.err.dump()
		})
	}

	private async check(doc: TextDocument, node: core.FileNode<core.AstNode>, context: core.ProjectData) {
		const checker = this.meta.getChecker(node.type)
		const ctx = core.CheckerContext.create(context, { doc })
		await ctx.symbols.contributeAsAsync('checker', async () => {
			await checker(core.StateProxy.create(node), ctx)
			node.checkerErrors = ctx.err.dump()
			this.lint(doc, node, context)
		})
	}

	private lint(doc: TextDocument, node: core.FileNode<core.AstNode>, context: core.ProjectData) {
		const errors: core.LanguageError[] = []
		for (const [ruleName, rawValue] of Object.entries(this.config.lint)) {
			const result = core.LinterConfigValue.destruct(rawValue)
			if (!result) {
				continue
			}
			const { ruleSeverity, ruleValue } = result
			const { configValidator, linter, nodePredicate } = this.meta.getLinter(ruleName)
			if (!configValidator(ruleName, ruleValue, this.logger)) {
				continue
			}
			const ctx = core.LinterContext.create(context, {
				doc,
				err: new core.LinterErrorReporter(ruleName, ruleSeverity, this.projectContext['errorSource']),
				ruleName,
				ruleValue,
			})
			core.traversePreOrder(node, () => true, () => true, (child) => {
				if (nodePredicate(child)) {
					linter(core.StateProxy.create(child), ctx)
				}
			})
			errors.push(...ctx.err.dump())
		}
		node.linterErrors = errors
	}

	public formatFile({ node, doc }: core.DocAndNode) {
		const formatter = this.meta.getFormatter(node.type)
		const context = this.processingContexts.get(node)
			?? this.createContext(this.createSymbols(), [ROOT_URI])
		const ctx = core.FormatterContext.create(context, { doc, tabSize: 2, insertSpaces: true })
		return formatter(node, ctx)
	}

	private createSymbols() {
		return new LayeredSymbolUtil(this.vanillaSymbols)
	}

	private createContext(
		symbols: core.SymbolUtil,
		roots: core.RootUriString[],
		ensureBindingStarted: (uri: string) => Promise<void> = async () => {},
	): core.ProjectData {
		return {
			cacheRoot: CACHE_URI,
			config: this.config,
			ensureBindingStarted,
			externals: this.client.externals,
			fs: this.fs,
			isDebugging: false,
			logger: this.logger,
			meta: this.meta,
			profilers: this.profilers,
			projectRoots: roots,
			roots,
			symbols,
			ctx: this.projectContext,
		}
	}

	private bindUris(uris: string[], context: core.ProjectData) {
		const ctx = core.UriBinderContext.create(context)
		ctx.symbols.contributeAs('uri_binder', () => {
			for (const binder of this.meta.uriBinders) {
				binder(uris, ctx)
			}
		})
	}

	private async getSources(uri: string, content: string, options: SpyglassProcessingOptions) {
		const sources = new Map<string, string>([[BUILTIN_MCDOC_URI, builtinMcdoc]])
		for (const dependencyUri of options.dependencyUris ?? []) {
			const dependency = await this.readFile(dependencyUri)
			if (dependency === undefined) {
				throw new Error(`Cannot read Spyglass dependency ${dependencyUri}`)
			}
			sources.set(dependencyUri, dependency)
		}
		if (options.projectRoot) {
			for (const projectUri of await this.client.fs.listFiles(options.projectRoot)) {
				const source = await this.readFile(projectUri)
				if (source !== undefined) {
					sources.set(projectUri, source)
				}
			}
		}
		sources.set(uri, content)
		return sources
	}

	private getRoots(options: SpyglassProcessingOptions): core.RootUriString[] {
		return [...new Set([options.projectRoot, DEPENDENCY_URI, ROOT_URI].filter((root): root is core.RootUriString => root !== undefined))]
			.sort((a, b) => b.length - a.length)
	}

	public getUnsavedFileUri(gen: ConfigGenerator) {
		if (gen.id === 'pack_mcmeta') {
			return `${UNSAVED_URI}pack.mcmeta`
		}
		if (gen.id === 'sounds') {
			return `${UNSAVED_URI}assets/minecraft/sounds.json`
		}
		const pack = gen.tags?.includes('assets') ? 'assets' : 'data'
		return `${UNSAVED_URI}${pack}/draft/${genPath(gen, this.version)}/draft${gen.ext ?? '.json'}`
	}

	public static async create(versionId: VersionId, client: SpyglassClient) {
		await Promise.allSettled(INITIAL_DIRS.map(async uri => client.externals.fs.mkdir(uri)))
		const version = siteConfig.versions.find(v => v.id === versionId)!
		const logger = console
		const config = core.ConfigService.merge(core.VanillaConfig, {
			env: {
				gameVersion: version.dynamic ? version.id : version.ref,
				dependencies: [],
				customResources: {
					text_component: {
						category: 'text_component',
					},
					world: {
						category: 'world',
					},
					...Object.fromEntries(siteConfig.generators.filter(gen => gen.dependency).map(gen =>
						[gen.path ?? gen.id, {
							category: gen.id,
							pack: gen.tags?.includes('assets') ? 'assets' : 'data',
						}]
					)),
				},
			},
			lint: {
				idOmitDefaultNamespace: false,
				undeclaredSymbol: [
					{
						if: { category: ['bossbar', 'objective', 'team', 'shader'] },
						then: { declare: 'block' },
					},
					...core.VanillaConfig.lint.undeclaredSymbol as any[],
				],
			},
		})
		const meta = new core.MetaRegistry()
		const fs = core.FileService.create(client.externals, CACHE_URI)
		const profilers = core.ProfilerFactory.noop()
		const initializerContext: core.ProjectInitializerContext = {
			cacheRoot: CACHE_URI,
			config,
			externals: client.externals,
			isDebugging: false,
			logger,
			meta,
			projectRoots: [ROOT_URI],
		}
		mcdoc.initialize(initializerContext)
		const projectContext = await initialize(initializerContext) ?? {}
		const symbols = new core.SymbolUtil({})
		for (const [id, { registrar }] of meta.symbolRegistrars) {
			symbols.contributeAs(`symbol_registrar/${id}`, () => {
				registrar(symbols, { logger })
			})
		}
		return new SpyglassService(
			versionId,
			logger,
			config,
			meta,
			fs,
			profilers,
			projectContext,
			symbols.global,
			client,
		)
	}
}

const initialize: core.ProjectInitializer = async (ctx) => {
	const { config, logger, meta } = ctx

	try {
		const vanillaMcdoc = await fetchVanillaMcdoc()
		meta.registerSymbolRegistrar('vanilla-mcdoc', {
			checksum: vanillaMcdoc.ref,
			registrar: vanillaMcdocRegistrar(vanillaMcdoc, logger),
		})
	} catch (e) {
		logger.error(`Failed to register vanilla-mcdoc: ${e}`)
		throw e
	}

	try {
		meta.registerUriBinder(je.binder.uriBinder)
	} catch (e) {
		logger.error(`Failed to register URI binder: ${e}`)
		throw e
	}

	let versions: VersionMeta[]
	let release: ReleaseVersion
	let version: ConfigVersion | undefined
	try {
		versions = await fetchVersions()
		release = config.env.gameVersion as ReleaseVersion
		version = siteConfig.versions.find(v => {
			return v.dynamic ? v.id === release : v.ref === release
		})
		if (version !== undefined) {
			logger.info(`[initialize] Found game version matching ${release}: ${JSON.stringify(version)}`)
		} else {
			logger.error(`[initialize] Failed finding game version matching ${release}`)
			return
		}
	} catch (e) {
		logger.error(`Failed to fetch versions: ${e}`)
		throw e
	}

	let summary: je.dependency.McmetaSummary
	try {
		summary = {
			registries: Object.fromEntries((await fetchRegistries(version.id)).entries()),
			blocks: Object.fromEntries([...(await fetchBlockStates(version.id)).entries()]
				.map(([id, data]) => [id, data])),
			fluids: je.dependency.Fluids,
			commands: { type: 'root', children: {} },
		}
	
		const versionChecksum = getVersionChecksum(version.id)
	
		meta.registerSymbolRegistrar('mcmeta-summary', {
			checksum: versionChecksum,
			registrar: je.dependency.symbolRegistrar(summary, release),
		})
	} catch (e) {
		logger.error(`Failed to register symbol registrar: ${e}`)
		throw e
	}

	try {
		je.registerMcdocAttributes(meta, summary.commands, release)
		je.registerPackFormatAttribute(meta, versions as any as je.dependency.McmetaVersions, [])
	} catch (e) {
		logger.error(`Failed to register mcdoc attributes: ${e}`)
		throw e
	}

	json.getInitializer()(ctx)
	je.json.initialize(ctx)
	je.mcf.initialize(ctx, summary.commands, release)
	nbt.initialize(ctx)

	return { loadedVersion: release }
}

const VanillaMcdocUri = 'mcdoc://vanilla-mcdoc/symbols.json'

const DensityPredicateTypeId = '::java::data::worldgen::template_pool::DensityPredicate'

function patchVanillaMcdocTypeDef(id: string, typeDef: unknown): unknown {
	if (id !== DensityPredicateTypeId || !typeDef || typeof typeDef !== 'object') {
		return typeDef
	}
	const struct = typeDef as { kind?: unknown, fields?: unknown }
	if (struct.kind !== 'struct' || !Array.isArray(struct.fields)) {
		return typeDef
	}
	// `required_corners` can be a single integer or a `[min, max]` range of integers.
	// vanilla-mcdoc currently only allows a single integer, so accept both here.
	const fields = struct.fields.map(field => {
		if (!field || typeof field !== 'object') {
			return field
		}
		const pair = field as { kind?: unknown, key?: unknown, type?: unknown }
		if (pair.kind !== 'pair' || pair.key !== 'required_corners') {
			return field
		}
		return {
			...pair,
			type: {
				kind: 'union',
				members: [
					pair.type,
					{
						kind: 'list',
						item: pair.type,
						lengthRange: { kind: 0, min: 2, max: 2 },
					},
				],
			},
		}
	})
	return { ...struct, fields }
}

function vanillaMcdocRegistrar(vanillaMcdoc: VanillaMcdocSymbols, logger: core.Logger): core.SymbolRegistrar {
	return (symbols) => {
		try {
			const start = performance.now()
			for (const [id, typeDef] of Object.entries(vanillaMcdoc.mcdoc)) {
				symbols.query(VanillaMcdocUri, 'mcdoc', id).enter({
					data: { data: { typeDef: patchVanillaMcdocTypeDef(id, typeDef) as any } },
					usage: { type: 'declaration' },
				})
			}
			for (const [dispatcher, ids] of Object.entries(vanillaMcdoc['mcdoc/dispatcher'])) {
				symbols.query(VanillaMcdocUri, 'mcdoc/dispatcher', dispatcher)
					.enter({ usage: { type: 'declaration' } })
					.onEach(Object.entries(ids), ([id, typeDef], query) => {
						query.member(id, (memberQuery) => {
							memberQuery.enter({
								data: { data: { typeDef } },
								usage: { type: 'declaration' },
							})
						})
					})
			}
			const duration = performance.now() - start
			logger.info(`[vanillaMcdocRegistrar] Done in ${duration}ms`)
		} catch (e) {

		}
	}
}
