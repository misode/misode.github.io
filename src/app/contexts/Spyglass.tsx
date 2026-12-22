import type { ComponentChildren } from 'preact'
import { createContext } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import { useAsync } from '../hooks/useAsync.js'
import type { SpyglassService } from '../services/Spyglass.js'
import { SpyglassClient } from '../services/Spyglass.js'
import { useVersion } from './Version.jsx'

interface SpyglassContext {
	client: SpyglassClient
	service: SpyglassService | undefined
	serviceLoading: boolean
}

const SpyglassContext = createContext<SpyglassContext | undefined>(undefined)

export function useSpyglass(): SpyglassContext {
	const ctx = useContext(SpyglassContext)
	if (ctx === undefined) {
		throw new Error('Cannot use Spyglass context')
	}
	return ctx
}

export function useProjectFileRevision() {
	const { service } = useSpyglass()
	const [revision, setRevision] = useState(0)

	useEffect(() => {
		if (!service) {
			return
		}
		return service.watchProjectFiles(() => setRevision(value => value + 1))
	}, [service])

	return revision
}

export function SpyglassProvider({ children }: { children: ComponentChildren }) {
	const { version } = useVersion()
	const [client] = useState(new SpyglassClient())

	const { value: service, loading: serviceLoading } = useAsync(() => {
		return client.createService(version)
	}, [client, version])

	useEffect(() => {
		if (!service) {
			return
		}
		return () => {
			service.close().catch(error => {
				console.error('[SpyglassProvider] Failed to close service', error)
			})
		}
	}, [service])

	const value: SpyglassContext = {
		client,
		service,
		serviceLoading,
	}

	return <SpyglassContext.Provider value={value}>
		{children}
	</SpyglassContext.Provider>
}
