import type { AstNode, DocAndNode, FileNode, Range } from '@spyglassmc/core'
import { dissectUri } from '@spyglassmc/java-edition/lib/binder/index.js'
import type { JsonNode } from '@spyglassmc/json'
import { JsonFileNode } from '@spyglassmc/json'
import { useCallback, useMemo } from 'preact/hooks'
import { useSpyglass } from '../../contexts/Spyglass.jsx'
import { cloneJsonNode, getRootType, reconcileEdit, simplifyType } from './McdocHelpers.js'
import type { McdocContext } from './McdocRenderer.jsx'
import { McdocRoot } from './McdocRenderer.jsx'

type JsonFileViewProps = {
	file: DocAndNode,
	node: JsonNode,
	onEdit: (edit: (node: FileNode<AstNode>) => void) => void,
}
export function JsonFileView({ file, node, onEdit }: JsonFileViewProps) {
	const { service } = useSpyglass()

	const checkerCtx = useMemo(() => {
		if (!service) {
			return undefined
		}
		const errors = [
			...file.node.binderErrors ?? [],
			...file.node.checkerErrors ?? [],
			...file.node.linterErrors ?? [],
		]
		return service.getCheckerContext(file.doc, errors, file.node)
	}, [file, service])

	const resourceType = useMemo(() => {
		if (file.doc.uri.endsWith('/pack.mcmeta')) {
			return 'pack_mcmeta'
		}
		if (!checkerCtx) {
			return undefined
		}
		const res = dissectUri(file.doc.uri, checkerCtx)
		return res?.category
	}, [file, checkerCtx])

	const rootType = useMemo(() => {
		return resourceType ? getRootType(resourceType) : undefined
	}, [resourceType])

	const makeEdit = useCallback((edit: (range: Range) => JsonNode | undefined) => {
		if (!service) {
			return
		}
		onEdit((fileNode) => {
			const jsonFile = fileNode.children[0]
			if (JsonFileNode.is(jsonFile)) {
				const node = jsonFile.children[0]
				const oldNode = cloneJsonNode(node)
				const newNode = edit(node.range)
				if (newNode !== undefined) {
					if (rootType && checkerCtx) {
						reconcileEdit(rootType, checkerCtx, oldNode, newNode)
					}
					newNode.parent = jsonFile
					jsonFile.children[0] = newNode
				}
			}
		})
	}, [service, onEdit, rootType, checkerCtx])

	const ctx = useMemo<McdocContext | undefined>(() => {
		return checkerCtx ? { ...checkerCtx, makeEdit } : undefined
	}, [checkerCtx, makeEdit])

	const mcdocType = useMemo(() => {
		if (!ctx || !rootType) {
			return undefined
		}
		return simplifyType(rootType, ctx)
	}, [rootType, ctx])

	return <div class="file-view node-root" data-category={getCategory(resourceType)}>
		{(ctx && mcdocType) && <McdocRoot type={mcdocType} node={node} ctx={ctx} />}
	</div>
}

function getCategory(type: string | undefined) {
	switch (type) {
		case 'item_modifier': return 'function'
		case 'predicate': return 'predicate'
		default: return undefined
	}
}
