// @protected-copy scope=file
// Bot settings: run the bot's chat as a restricted clauz3 session (off by default), and how each
// of its owner rules is enforced once it does.
import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { Clauz3BotSessionView } from '../../../../shared/clauz3/clauz3-bot-session-view'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'

export function Clauz3BotSettingsGroup({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const [view, setView] = useState<Clauz3BotSessionView | null>(null)
  useEffect(() => {
    let live = true
    // A bot on another computer has no settings here: the group stays hidden.
    window.api.clauz3Bots.get({ botId: bot.id }).then(
      (next) => live && setView(next),
      () => live && setView(null)
    )
    return () => {
      live = false
    }
  }, [bot.id])
  if (!view) {
    return null
  }
  const restricted = view.sessionMode === 'clauz3-restricted'
  const title = t('clauz3.bots.restricted', 'Restricted clauz3 session')
  return (
    <SettingsInsetGroup
      title={t('clauz3.bots.group', 'clauz3')}
      foot={
        restricted
          ? t(
              'clauz3.bots.footOn',
              'The next chat start runs without a shell or file tools: every action is a proved program. Reads are approved by policy; anything else waits for you. Its folder needs {{libraries}} installed.',
              { libraries: view.libraries.join(', ') }
            )
          : t(
              'clauz3.bots.footOff',
              'Off: the bot runs with its normal tools. On, its chat can act only through clauz3 programs you or its policy approve.'
            )
      }
    >
      <SettingsInsetRow
        icon={<ShieldCheck />}
        title={title}
        detail={
          view.agentSupported
            ? undefined
            : t('clauz3.bots.claudeOnly', 'Only Claude bots can run restricted.')
        }
        end={
          <Switch
            size="compact"
            checked={restricted}
            disabled={!view.agentSupported && !restricted}
            aria-label={title}
            onCheckedChange={(checked) => {
              window.api.clauz3Bots
                .set({
                  botId: bot.id,
                  sessionMode: checked ? 'clauz3-restricted' : 'native'
                })
                .then(setView, (error: unknown) => toast.error(String(error)))
            }}
          />
        }
      />
      {restricted
        ? view.rules.map((rule) => (
            <SettingsInsetRow
              key={rule.rule}
              title={rule.rule}
              wrapDetail
              detail={`${
                rule.status === 'enforced'
                  ? t('clauz3.bots.enforced', 'Enforced')
                  : t('clauz3.bots.advisory', 'Advisory')
              }: ${rule.how}`}
            />
          ))
        : null}
    </SettingsInsetGroup>
  )
}
