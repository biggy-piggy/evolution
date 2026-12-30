import type { Building, Community, Connection, Skill, Weather } from '../sim/protocol'
import { tribes, type Biome } from '../world/types'
import { activeDetour } from './connectionView'
import styles from '../App.module.css'

export const biomeNames: Record<Biome, string> = {
  ocean: 'Океан',
  shallow: 'Мелководье',
  beach: 'Побережье',
  grass: 'Равнина',
  forest: 'Лес',
  desert: 'Пустыня',
  rock: 'Скалы',
  snow: 'Снега',
}

const skillNames: Record<Skill, string> = {
  tools: 'Орудия', fire: 'Огонь', shelter: 'Укрытия', boats: 'Лодки', farming: 'Земледелие',
  herding: 'Скотоводство', storage: 'Хранение запасов', trade: 'Торговля', engineering: 'Строительство',
  power: 'Энергетика', transport: 'Транспорт',
}

export const buildingNames: Record<Building, string> = {
  camp: 'Стоянка', hearth: 'Очаг', hut: 'Хижина', field: 'Поле', pasture: 'Пастбище',
  granary: 'Амбар', village: 'Деревня', port: 'Порт', town: 'Городок', canal: 'Канал',
  dam: 'Плотина', plant: 'Электростанция', city: 'Город',
}

export const connectionNames: Record<Connection['mode'], string> = {
  trail: 'Тропа', road: 'Дорога', ferry: 'Паром', bridge: 'Мост',
}

export function connectionLabel(link: Connection, name: string) {
  return [name,
    link.closed ? (link.mode === 'trail' || link.mode === 'road' ? 'Закрыта' : 'Закрыт') : undefined,
    activeDetour(link) ? 'Временный обход' : undefined,
    link.ferryActive ? 'Ходит независимый паром' : undefined,
  ].filter(Boolean).join(' · ')
}

export const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 })
const temperature = new Intl.NumberFormat('ru', { signDisplay: 'exceptZero', maximumFractionDigits: 1 })
const percent = new Intl.NumberFormat('ru', { style: 'percent' })

export function temperatureLabel(value: number) {
  return `${temperature.format(value)} °C`
}

export function weatherLabel(weather: Weather) {
  const conditions = [
    weather.rain > 0 && `дождь ${percent.format(weather.rain)}`,
    weather.snow > 0 && `снег ${percent.format(weather.snow)}`,
  ].filter(Boolean)
  return [temperatureLabel(weather.temperature), ...conditions].join(' · ')
}

export function SocietyDetails({ community, links }: { community: Community; links: readonly Connection[] }) {
  const society = community.society
  if (!society) return null

  const connections = links.filter(link => link.from === community.tribeId || link.to === community.tribeId)
  return (
    <dl className={styles.societyDetails}>
      <div>
        <dt>Знания</dt>
        <dd>{society.skills.length ? (
          <ul className={styles.traits}>{society.skills.map(skill => <li key={skill}>{skillNames[skill]}</li>)}</ul>
        ) : 'Пока нет открытий'}</dd>
      </div>
      <div>
        <dt>Постройки</dt>
        <dd>{society.buildings.length ? (
          <ul className={styles.traits}>{society.buildings.map(building => <li key={building}>{buildingNames[building]}</li>)}</ul>
        ) : 'Пока нет построек'}</dd>
      </div>
      <div>
        <dt>Связи</dt>
        <dd>{connections.length ? (
          <ul className={styles.traits}>{connections.map(link => {
            const neighbor = link.from === community.tribeId ? link.to : link.from
            return <li key={`${link.from}-${link.to}-${link.mode}`}>{connectionLabel(link, `${tribes[neighbor].name} · ${connectionNames[link.mode]}`)}</li>
          })}</ul>
        ) : 'Пока нет связей'}</dd>
      </div>
      {society.nuclear && <div><dt>АЭС</dt><dd>{society.nuclear === 'operating' ? 'Работает' : 'Остановлена'}</dd></div>}
    </dl>
  )
}
