import * as core from '@spyglassmc/core'
import { BrowserExternals } from '@spyglassmc/core/lib/browser.js'
import { message } from '../Utils.js'

type IndexedDbFileSystemEvents = {
	add: string,
	change: string,
	unlink: string,
}

export class IndexedDbFileSystem extends core.EventDispatcher<IndexedDbFileSystemEvents> implements core.ExternalFileSystem {
	public static readonly dbName = 'misode-spyglass-fs'
	public static readonly dbVersion = 1
	public static readonly storeName = 'files'

	private readonly db: Promise<IDBDatabase>

	constructor() {
		super()
		this.db = new Promise((res, rej) => {
			const request = indexedDB.open(IndexedDbFileSystem.dbName, IndexedDbFileSystem.dbVersion)
			request.onerror = (e) => {
				console.warn('Database error', message((e.target as any)?.error))
				rej()
			}
			request.onsuccess = () => {
				res(request.result)
			}
			request.onupgradeneeded = (event) => {
				const db = (event.target as any).result as IDBDatabase
				db.createObjectStore(IndexedDbFileSystem.storeName, { keyPath: 'uri' })
			}
		})
	}

	async chmod(_location: core.FsLocation, _mode: number): Promise<void> {
		return
	}

	async mkdir(
		location: core.FsLocation,
		options?: { mode?: number | undefined, recursive?: boolean | undefined } | undefined,
	): Promise<void> {
		const uri = core.fileUtil.ensureEndingSlash(location.toString())
		const directories = options?.recursive ? getDirectoryUris(uri) : [uri]
		for (const directory of directories) {
			await this.createDirectory(directory, options?.recursive ?? false)
		}
	}

	private async createDirectory(uri: string, allowExisting: boolean): Promise<void> {
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readwrite')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const getRequest = store.get(uri)
			getRequest.onsuccess = () => {
				const entry = getRequest.result
				if (entry !== undefined) {
					if (allowExisting && entry.type === 'directory') {
						res()
					} else {
						rej(BrowserExternals.error.createKind('EEXIST', uri))
					}
				} else {
					store.put({ uri, type: 'directory' })
				}
			}
			transaction.oncomplete = () => res()
			transaction.onerror = () => rej(transaction.error)
			transaction.onabort = () => rej(transaction.error)
		})
	}

	async readdir(location: core.FsLocation): Promise<{ name: string, isDirectory(): boolean, isFile(): boolean, isSymbolicLink(): boolean }[]> {
		const uri = core.fileUtil.ensureEndingSlash(location.toString())
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readonly')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const request = store.openCursor(IDBKeyRange.bound(uri, uri + '\uffff'))
			const result = new Map<string, { name: string, isDirectory(): boolean, isFile(): boolean, isSymbolicLink(): boolean }>()
			request.onsuccess = () => {
				if (request.result) {
					const entry = request.result.value
					const childPath = request.result.key.toString().slice(uri.length)
					const segments = childPath.split('/').filter(Boolean)
					const name = segments[0]
					if (name !== undefined) {
						const isDirectory = segments.length > 1 || entry.type === 'directory'
						if (isDirectory || !result.has(name)) {
							result.set(name, {
								name,
								isDirectory: () => isDirectory,
								isFile: () => !isDirectory && entry.type === 'file',
								isSymbolicLink: () => false,
							})
						}
					}
					request.result.continue()
				} else {
					res([...result.values()])
				}
			}
			request.onerror = () => {
				rej()
			}
		})
	}

	async listFiles(location: core.FsLocation): Promise<string[]> {
		const uri = core.fileUtil.ensureEndingSlash(location.toString())
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readonly')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const request = store.openCursor(IDBKeyRange.bound(uri, uri + '\uffff'))
			const result: string[] = []
			request.onsuccess = () => {
				if (request.result) {
					if (request.result.value.type === 'file') {
						result.push(request.result.key.toString())
					}
					request.result.continue()
				} else {
					res(result)
				}
			}
			request.onerror = () => {
				rej(request.error)
			}
		})
	}
	async readFile(location: core.FsLocation): Promise<Uint8Array> {
		const uri = location.toString()
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readonly')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const request = store.get(uri)
			request.onsuccess = () => {
				const entry = request.result
				if (!entry) {
					rej(BrowserExternals.error.createKind('ENOENT', uri))
				} else if (entry.type === 'directory') {
					rej(BrowserExternals.error.createKind('EISDIR', uri))
				} else {
					res(entry.content)
				}
			}
			request.onerror = () => {
				rej()
			}
		})
	}
	async showFile(_location: core.FsLocation): Promise<void> {
		throw new Error('showFile not supported on browser')
	}
	async stat(location: core.FsLocation): Promise<{ isDirectory(): boolean, isFile(): boolean, isSymbolicLink(): boolean }> {
		const uri = location.toString()
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readonly')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const request = store.get(uri)
			request.onsuccess = () => {
				const entry = request.result
				if (!entry) {
					rej(BrowserExternals.error.createKind('ENOENT', uri))
				} else {
					res({
						isDirectory: () => entry.type === 'directory',
						isFile: () => entry.type === 'file',
						isSymbolicLink: () => false,
					})
				}
			}
			request.onerror = () => {
				rej()
			}
		})
	}
	async unlink(location: core.FsLocation): Promise<void> {
		return this.rm(location)
	}
	async rm(location: core.FsLocation, options?: { recursive?: boolean | undefined } | undefined): Promise<void> {
		const uri = location.toString()
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readwrite')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const getRequest = store.get(uri)
			const deletedUris: string[] = []
			getRequest.onsuccess = () => {
				const entry = getRequest.result
				if (!entry) {
					rej(BrowserExternals.error.createKind('ENOENT', uri))
				} else if (entry.type === 'directory' && !options?.recursive) {
					rej(BrowserExternals.error.createKind('EISDIR', uri))
				} else {
					const range = entry.type === 'directory'
						? IDBKeyRange.bound(uri, uri + '\uffff')
						: IDBKeyRange.only(uri)
					const cursorRequest = store.openCursor(range)
					cursorRequest.onsuccess = () => {
						if (cursorRequest.result) {
							if (cursorRequest.result.value.type === 'file') {
								deletedUris.push(cursorRequest.result.key.toString())
							}
							cursorRequest.result.delete()
							cursorRequest.result.continue()
						}
					}
				}
			}
			getRequest.onerror = () => {
				rej()
			}
			transaction.oncomplete = () => {
				for (const deletedUri of deletedUris) {
					this.emit('unlink', deletedUri)
				}
				res()
			}
			transaction.onerror = () => rej(transaction.error)
			transaction.onabort = () => rej(transaction.error)
		})
	}
	async writeFile(
		location: core.FsLocation,
		data: string | Uint8Array,
		_options?: { mode?: number | undefined } | undefined,
	): Promise<void> {
		const uri = location.toString()
		const parentUri = uri.slice(0, uri.lastIndexOf('/') + 1)
		await this.mkdir(parentUri, { recursive: true })
		if (typeof data === 'string') {
			data = new TextEncoder().encode(data)
		}
		const db = await this.db
		return new Promise((res, rej) => {
			const transaction = db.transaction(IndexedDbFileSystem.storeName, 'readwrite')
			const store = transaction.objectStore(IndexedDbFileSystem.storeName)
			const getRequest = store.get(uri)
			let event: 'add' | 'change' = 'add'
			getRequest.onsuccess = () => {
				const entry = getRequest.result
				if (entry?.type === 'directory') {
					rej(BrowserExternals.error.createKind('EISDIR', uri))
					transaction.abort()
					return
				}
				event = entry === undefined ? 'add' : 'change'
				const putRequest = store.put({ uri, type: 'file', content: data })
				putRequest.onerror = () => {
					rej(putRequest.error)
				}
			}
			getRequest.onerror = () => {
				rej(getRequest.error)
			}
			transaction.oncomplete = () => {
				this.emit(event, uri)
				res()
			}
			transaction.onerror = () => rej(transaction.error)
			transaction.onabort = () => rej(transaction.error)
		})
	}
}

export class IndexedDbProjectRootsWatcher extends core.EventDispatcher<core.FileWatcherEventMap> implements core.FileWatcher {
	public readonly watchedFiles = new core.UriStore()
	private readonly abortController = new AbortController()

	constructor(
		private readonly fs: IndexedDbFileSystem,
		private readonly roots: string[],
	) {
		super()
		fs.on('add', uri => this.add(uri), { signal: this.abortController.signal })
		fs.on('change', uri => this.change(uri), { signal: this.abortController.signal })
		fs.on('unlink', uri => this.unlink(uri), { signal: this.abortController.signal })
	}

	async ready(): Promise<void> {
		const files = await Promise.all(this.roots.map(root => this.fs.listFiles(root)))
		for (const uri of files.flat()) {
			if (this.isInRoots(uri)) {
				this.watchedFiles.add(uri)
			}
		}
		this.emit('ready', undefined)
	}

	async close(): Promise<void> {
		this.abortController.abort()
	}

	private isInRoots(uri: string) {
		return this.roots.some(root => uri.startsWith(root))
	}

	private add(uri: string) {
		if (!this.isInRoots(uri) || this.watchedFiles.has(uri)) {
			return
		}
		this.watchedFiles.add(uri)
		this.emit('add', uri)
	}

	private change(uri: string) {
		if (!this.isInRoots(uri)) {
			return
		}
		if (!this.watchedFiles.has(uri)) {
			this.add(uri)
		} else {
			this.emit('change', uri)
		}
	}

	private unlink(uri: string) {
		if (!this.isInRoots(uri) || !this.watchedFiles.has(uri)) {
			return
		}
		this.watchedFiles.delete(uri)
		this.emit('unlink', uri)
	}
}

function getDirectoryUris(uri: string): string[] {
	const schemeEnd = uri.indexOf('://')
	if (schemeEnd < 0) {
		return [uri]
	}
	let current = uri.slice(0, schemeEnd + 3)
	return uri.slice(schemeEnd + 3).split('/').filter(Boolean).map(segment => {
		current += `/${segment}/`
		return current
	})
}

export async function readdirRecursive(fs: core.ExternalFileSystem, location: string): Promise<string[]> {
	const uri = core.fileUtil.ensureEndingSlash(location)
	const entries = await fs.readdir(uri)
	const nested = await Promise.all(entries.map(async entry => {
		if (entry.isFile()) {
			return [entry.name]
		}
		if (entry.isDirectory()) {
			return (await readdirRecursive(fs, `${uri}${entry.name}/`)).map(path => `${entry.name}/${path}`)
		}
		return []
	}))
	return nested.flat()
}
