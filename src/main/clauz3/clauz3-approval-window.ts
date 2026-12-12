// Window-only: a clauz3 decision comes from a person acting in this app's main frame. No runtime
// RPC, CLI verb, automation, plugin frame or paired client reaches these handlers.
import { ipcMain, Notification, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  CLAUZ3_PANEL_DECISIONS,
  type Clauz3ApprovalCardView,
  type Clauz3DecideResult
} from '../../shared/clauz3/clauz3-approval-view'
import { showDesktopNotification } from '../notifications/desktop-notification'
import { getClauz3ApprovalBroker, setClauz3ApprovalSink } from './clauz3-approvals'

export const CLAUZ3_APPROVALS_CHANGED = 'clauz3Approvals:changed'
export const CLAUZ3_APPROVALS_REVEAL = 'clauz3Approvals:reveal'
const LIST = 'clauz3Approvals:list'
const DECIDE = 'clauz3Approvals:decide'
const DISMISS = 'clauz3Approvals:dismiss'

const DecideArgs = lazyZodSchema(() =>
  z.object({
    cardId: z.string().uuid(),
    decision: z.enum(CLAUZ3_PANEL_DECISIONS),
    remember: z.boolean().optional(),
    feedback: z.string().max(4_000).optional()
  })
)

const DismissArgs = lazyZodSchema(() => z.object({ cardId: z.string().uuid() }))

/** Whether the call comes from this window's own top-level document, not a subframe or another window. */
export function isOwnerFrame(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  window: BrowserWindow
): boolean {
  return (
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === window.webContents.mainFrame
  )
}

export function registerClauz3ApprovalWindow(mainWindow: BrowserWindow): void {
  const broker = getClauz3ApprovalBroker()
  const send = (channel: string, payload: unknown): void => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload)
    }
  }
  setClauz3ApprovalSink({
    changed: () => send(CLAUZ3_APPROVALS_CHANGED, broker.snapshot()),
    requested: (card) => notifyRequest(mainWindow, card, send)
  })
  ipcMain.removeHandler(LIST)
  ipcMain.removeHandler(DECIDE)
  ipcMain.removeHandler(DISMISS)
  ipcMain.handle(LIST, (event) => {
    if (!isOwnerFrame(event, mainWindow)) {
      throw new Error('clauz3 approvals are only available to the Orca window')
    }
    return broker.snapshot()
  })
  ipcMain.handle(DECIDE, (event, raw: unknown): Promise<Clauz3DecideResult> => {
    if (!isOwnerFrame(event, mainWindow)) {
      throw new Error('clauz3 decisions can only be made in the Orca window')
    }
    return broker.decide(DecideArgs.parse(raw))
  })
  ipcMain.handle(DISMISS, (event, raw: unknown): boolean => {
    if (!isOwnerFrame(event, mainWindow)) {
      throw new Error('clauz3 approvals can only be dismissed in the Orca window')
    }
    return broker.dismiss(DismissArgs.parse(raw).cardId)
  })
  mainWindow.on('closed', () => setClauz3ApprovalSink(null))
}

/** The OS notice carries the target and counts only: never the program or anything secret. */
function notifyRequest(
  mainWindow: BrowserWindow,
  card: Clauz3ApprovalCardView,
  send: (channel: string, payload: unknown) => void
): void {
  // The in-pane card and the sidebar badge already show a request to someone looking at Orca.
  if (!Notification.isSupported() || (mainWindow.isFocused() && mainWindow.isVisible())) {
    return
  }
  const gaps = card.coverage.filter((entry) => entry.gap).length
  const notification = new Notification({
    title: 'clauz3: an agent is waiting for your approval',
    body: `${card.session.agent} wants to run a program on ${card.target}${gaps ? ` (${gaps} coverage gap${gaps === 1 ? '' : 's'})` : ''}.`
  })
  notification.on('click', () => {
    if (mainWindow.isDestroyed()) {
      return
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()
    send(CLAUZ3_APPROVALS_REVEAL, { cardId: card.cardId })
  })
  showDesktopNotification(notification)
}
