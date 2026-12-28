import type { AstNode, DocAndNode, FileNode } from '@spyglassmc/core'
import { JsonFileNode } from '@spyglassmc/json'
import { useErrorBoundary } from 'preact/hooks'
import { useSpyglass } from '../../contexts/Spyglass.jsx'
import { message } from '../../Utils.js'
import { ErrorPanel } from '../ErrorPanel.jsx'
import { JsonFileView } from './JsonFileView.jsx'

type FileViewProps = {
	file: DocAndNode | undefined,
	onEdit: (edit: (node: FileNode<AstNode>) => void) => void,
}
export function FileView({ file, onEdit }: FileViewProps) {
	const { serviceLoading } = useSpyglass()

	const [error, errorRetry] = useErrorBoundary()
	if (error) {
		const viewError = new Error(`Error viewing the file: ${message(error)}`)
		if (error.stack) {
			viewError.stack = error.stack
		}
		return <ErrorPanel error={viewError} onDismiss={errorRetry} />
	}

	if (!file || serviceLoading) {
		return <div class="file-view flex flex-col gap-1">
			<div class="skeleton rounded-md h-[34px] w-[200px]"></div>
			<div class="skeleton rounded-md h-[34px] w-[240px]"></div>
			<div class="skeleton rounded-md h-[34px] w-[190px] ml-[18px]"></div>
			<div class="skeleton rounded-md h-[34px] w-[130px] ml-[18px]"></div>
			<div class="skeleton rounded-md h-[34px] w-[290px]"></div>
		</div>
	}

	const fileNode = file.node.children[0]
	if (JsonFileNode.is(fileNode)) {
		return <JsonFileView file={file} node={fileNode.children[0]} onEdit={onEdit} />
	}

	return <ErrorPanel error={`Cannot view file ${file.doc.uri} type ${fileNode?.type}`} />
}
