import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const clauz3BotsApi = {
  get: (args) => ipcRenderer.invoke('clauz3Bots:get', args),
  set: (args) => ipcRenderer.invoke('clauz3Bots:set', args)
} satisfies PreloadApi['clauz3Bots']
