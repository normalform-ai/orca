import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const clauz3ApprovalsApi = {
  list: () => ipcRenderer.invoke('clauz3Approvals:list'),
  decide: (args) => ipcRenderer.invoke('clauz3Approvals:decide', args),
  dismiss: (args) => ipcRenderer.invoke('clauz3Approvals:dismiss', args),
  onChanged: (callback) => {
    const listener = (_event: unknown, snapshot: Parameters<typeof callback>[0]): void =>
      callback(snapshot)
    ipcRenderer.on('clauz3Approvals:changed', listener)
    return () => ipcRenderer.removeListener('clauz3Approvals:changed', listener)
  },
  onReveal: (callback) => {
    const listener = (_event: unknown, target: Parameters<typeof callback>[0]): void =>
      callback(target)
    ipcRenderer.on('clauz3Approvals:reveal', listener)
    return () => ipcRenderer.removeListener('clauz3Approvals:reveal', listener)
  }
} satisfies PreloadApi['clauz3Approvals']
