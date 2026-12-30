import { capturedCity } from '../sim/cityPower'
import { crisisAt, crisisBlackout } from '../sim/crisisSite'
import type { Automation, Authority, Community, Crisis, StoryEvent } from '../sim/protocol'
import { tribes, type TribeId, type WorldMap } from '../world/types'
import { biomeNames, number } from './SocietyDetails'
import styles from '../App.module.css'

const crisisNames: Record<Crisis['kind'], string> = {
  earthquake: 'Землетрясение', eruption: 'Извержение', tsunami: 'Цунами', flood: 'Наводнение',
  fire: 'Лесной пожар', war: 'Война', damBreak: 'Прорыв плотины', plantAccident: 'Авария на АЭС',
}
const crisisPhases: Record<Crisis['phase'], string> = {
  warning: 'Предупреждение', impact: 'В разгаре', recovery: 'Восстановление', trace: 'След бедствия',
}
const authorityNames: Record<Authority, string> = {
  advice: 'Прогнозы и советы', city: 'Управление городскими службами', defense: 'Управление службами и обороной',
}
const responseNames: Record<NonNullable<Automation['response']>, string> = {
  ferry: 'Между берегами снова ходит паром.',
  restored: 'Блокада снята.',
  isolated: 'Сообщение не восстановлено.',
}

export function CommunityMemory({ community, world, findEvent, onEvent, eventTarget, onSacredPlace }: {
  community: Community
  world: WorldMap
  findEvent: (id: string) => StoryEvent | undefined
  onEvent: (event: StoryEvent) => void
  eventTarget: '#story-title' | '#place-history-title'
  onSacredPlace?: (cellId: number, tick: number, trigger: HTMLButtonElement) => void
}) {
  const memory = community.memory
  if (!memory) return null

  return (
    <>
      {memory.beliefs.length > 0 && (
        <section className={styles.consequenceDetails} aria-label="Обычаи">
          <h3>Обычаи</h3>
          <ul>
            {memory.beliefs.map(belief => {
              const site = world.cells[belief.cellId]
              const place = site ? `Священное место · ${biomeNames[site.biome]}` : 'Священное место'
              return (
                <li key={`${belief.sourceEventId}-${belief.cellId}-${belief.name}`}>
                  <strong>{belief.name}</strong>
                  {belief.reason && <p>{belief.reason}</p>}
                  {belief.practice && <p>{belief.practice}</p>}
                  {site && onSacredPlace ? (
                    <button className={`${styles.control} ${styles.consequenceLink}`} type="button"
                      onClick={event => onSacredPlace(belief.cellId, belief.foundedAt, event.currentTarget)}>{place}</button>
                  ) : <p>{place}</p>}
                  <p>{belief.hospitality
                    ? 'Если хватает запасов, обычай побуждает дать путникам приют даже при нейтральных отношениях.'
                    : 'Решение о приюте зависит от запасов и отношений с путниками.'}</p>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {memory.relations.length > 0 && (
        <section className={styles.consequenceDetails} aria-label="Отношения с соседями">
          <h3>Отношения с соседями</h3>
          <ul>
            {memory.relations.map(relation => {
              const source = findEvent(relation.sourceEventId)
              const trust = relation.trust > 0 ? 'Доверие' : relation.trust < 0 ? 'Недоверие' : 'Нейтральные отношения'
              return (
                <li key={relation.tribeId}>
                  <strong>{tribes[relation.tribeId].name} · {trust}</strong>
                  <p>{relation.reason}</p>
                  {source && (
                    <a className={styles.consequenceLink} href={eventTarget} aria-label={`Источник доверия · ${source.title}`}
                      onClick={event => {
                        event.preventDefault()
                        onEvent(source)
                      }}>{source.title}</a>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </>
  )
}

export interface CommunitySite {
  tribeId: TribeId
  home: number
  port?: number
}

export function communitySite(group: Community): CommunitySite {
  return { tribeId: group.tribeId, home: group.society?.home ?? group.cellId, port: group.society?.port }
}

function blackoutAt(crises: readonly Crisis[], site: CommunitySite) {
  return crisisBlackout(crises, site.tribeId, site.home, site.port)
}

export function affectsSite(crisis: Crisis, site: CommunitySite) {
  return crisisAt(crisis, site.tribeId, site.home) || blackoutAt([crisis], site)
}

export function CrisisDetails({ crises, world, sites }: {
  crises: readonly Crisis[]
  world: WorldMap
  sites: readonly CommunitySite[]
}) {
  if (!crises.length) return null

  return (
    <section className={styles.consequenceDetails} aria-label="Бедствия и восстановление">
      <h3>Бедствия и восстановление</h3>
      <ul>
        {crises.map(crisis => {
          const key = `${crisis.eventId}:${crisis.home ?? ''}:${crisis.otherHome ?? ''}`
          const parties = crisis.other && `${tribes[crisis.tribeId].name} и ${tribes[crisis.other].name}`
          if (crisis.kind === 'war' && crisis.phase === 'trace' && !crisis.impactId) {
            return (
              <li key={key}>
                <strong>Мирное соглашение</strong>
                {parties && <p>{parties}</p>}
                <p>Общины договорились делить воду до начала боевых действий.</p>
              </li>
            )
          }

          const refuge = crisis.refuge === undefined ? undefined : world.cells[crisis.refuge]
          const disruptive = crisis.phase === 'impact' || crisis.phase === 'recovery'
          const affected = sites.length ? sites : [{ tribeId: crisis.tribeId, home: crisis.home ?? crisis.cellId }]
          const incident = [crisis]
          const blackout = affected.some(site => blackoutAt(incident, site))
          return (
            <li key={key}>
              <strong>{crisisNames[crisis.kind]} · {crisisPhases[crisis.phase]}</strong>
              {parties && <p>{parties}</p>}
              {disruptive && (crisis.kind === 'war'
                ? <p>Торговля между общинами приостановлена.</p>
                : crisis.cells.length > 0 && <p>Пути через пострадавший район закрыты.</p>)}
              {blackout && <p>Без электричества</p>}
              {crisis.evacuated !== undefined && <p>Эвакуировано · {number.format(crisis.evacuated)}</p>}
              {crisis.losses !== undefined && <p>Потери · {number.format(crisis.losses)}</p>}
              {refuge && <p>Убежище · {biomeNames[refuge.biome]}</p>}
              {crisis.forecast && <p>{crisis.phase === 'warning' ? 'Прогноз дал время начать эвакуацию.' : 'Жителей предупредили заранее.'}</p>}
              {crisis.kind === 'plantAccident' && crisis.phase === 'trace' && <p>Зона отчуждения</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function MachineAuthority({ automation, sites, episode, onEpisode }: {
  automation?: Automation
  sites: readonly CommunitySite[]
  episode?: StoryEvent
  onEpisode?: (event: StoryEvent) => void
}) {
  if (!automation) return null
  const addressed = new Set(automation.cities.filter(city => city.home !== undefined).map(city => city.tribeId))
  const cities = automation.cities.filter(city => sites.some(site => site.tribeId === city.tribeId
    && (city.home === undefined ? !addressed.has(city.tribeId) : city.home === site.home)))
  const sharedTribes = new Set(cities.filter(city => cities.some(other =>
    other.tribeId === city.tribeId && other.home !== city.home)).map(city => city.tribeId))
  const cutOff = automation.blackout.filter(id => !sharedTribes.has(id)
    && sites.some(site => site.tribeId === id && capturedCity(automation, id, site.home)))
  if (!cities.length && !cutOff.length && !automation.checked && !automation.level) return null

  const { response } = automation
  const reason = episode?.reason.trim()
  const hasOutcomeReason = Boolean(reason) && episode?.kind === `automation-${response}`
  const summary = response && (response === 'ferry' || !hasOutcomeReason) ? responseNames[response] : undefined

  return (
    <section className={styles.consequenceDetails} aria-label="Полномочия машин">
      <h3>Полномочия машин</h3>
      {cities.length > 0 && (
        <ul>
          {cities.map(city => (
            <li key={`${city.tribeId}:${city.home ?? ''}`}>
              <strong>{tribes[city.tribeId].name} · {authorityNames[city.level]}</strong>
              {city.forecasts > 0 && <p>Сбывшиеся предупреждения · {number.format(city.forecasts)}</p>}
              {city.home !== undefined && sharedTribes.has(city.tribeId)
                && capturedCity(automation, city.tribeId, city.home) && <p>Без электричества</p>}
            </li>
          ))}
        </ul>
      )}
      {automation.level && <p>На планете · {authorityNames[automation.level]}</p>}
      {automation.checked && <p>{automation.uprising ? 'Машины перестали выполнять распоряжения людей.' : 'Восстания не произошло.'}</p>}
      {cutOff.length > 0 && <p>Без электричества · {cutOff.map(id => tribes[id].name).join(', ')}</p>}
      {summary && <p>{summary}</p>}
      {reason && <p>{reason}</p>}
      {episode && onEpisode && (
        <button type="button" className={`${styles.control} ${styles.consequenceLink}`} onClick={() => onEpisode(episode)}>
          Место события · {episode.title}
        </button>
      )}
    </section>
  )
}
