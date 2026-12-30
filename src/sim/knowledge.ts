import type { WorldMap } from '../world/types'
import type { Chronicle } from './events'
import type { DevelopedSettlement } from './population'
import type { Building, Skill } from './protocol'
import { isDry } from './route'

const discoveries = {
  tools: ['Каменные орудия', 'Община научилась обрабатывать камень для добычи пищи.'],
  fire: ['Огонь', 'Повторяющиеся холодные ночи научили людей сохранять огонь.'],
  shelter: ['Укрытия', 'Опыт защиты от осадков помог построить долговечные укрытия.'],
  boats: ['Лодки', 'Люди научились перевозить припасы вдоль берега и через воду.'],
  farming: ['Земледелие', 'Люди научились выращивать пищу на подходящей земле.'],
  herding: ['Стада', 'Опыт поиска пропитания помог содержать стада.'],
  storage: ['Хранение припасов', 'Избыток пищи и сезонные перебои научили сохранять урожай.'],
  trade: ['Торговля', 'Община научилась готовить запасы и материалы для регулярного обмена.'],
  engineering: ['Инженерия', 'Строителям удалось освоить расчёт больших сооружений.'],
  power: ['Энергоснабжение', 'Постройки и мастерские создали спрос на постоянный источник энергии.'],
  transport: ['Транспорт', 'Движение людей и грузов научило общину обслуживать транспорт.'],
} satisfies Record<Skill, readonly [string, string]>

export function learn(group: DevelopedSettlement, map: WorldMap, tick: number, coastal: boolean, log: Chronicle): DevelopedSettlement {
  if ((tick + group.foragePhase) % 24 !== 0 || group.population === 0) return group
  const { society, development } = group
  const { local, buildings } = society
  const skills = [...society.skills]
  const experience = { ...development.experience }
  const has = (skill: Skill) => skills.includes(skill)
  const working = group.task === 'field' || group.task === 'forage'
  const occupied = !group.boats && isDry(map, group.cellId) && group.food > group.population * 0.12
  if (!occupied) return group
  function practice(skill: Skill, opportunity: number, required: number, causes: readonly Skill[] = []) {
    if (has(skill) || opportunity <= 0) return
    experience[skill] = (experience[skill] ?? 0) + opportunity
    if (experience[skill]! < required) return
    skills.push(skill)
    const [title, reason] = discoveries[skill]
    log.record({ kind: `learn-${skill}`, participants: [group.tribeId], cellId: group.cellId, title, reason },
      causes.map(cause => `learn-${cause}`))
  }
  practice('tools', 0.6 + local.food + (working ? 0.4 : 0), 26)
  if (tick >= 3000 && has('tools')) {
    practice('fire', 0.36 + Math.max(0, 20 - local.temperature) / 22, 23, ['tools'])
    practice('shelter', 0.35 + local.rain + local.snow, 24, ['tools'])
  }
  if (tick >= 6000 && coastal && has('tools')) practice('boats', 0.64 + local.food * 0.28, 26, ['tools'])
  if (tick >= 9000 && has('tools')) {
    practice('farming', (local.freshWater ? 0.88 : local.rain - 0.34) * (1 - local.snow), 23, ['tools'])
    practice('herding', local.biome === 'grass' || local.biome === 'desert' ? 0.95 : local.food * 0.15, 20, ['tools'])
    practice('storage', group.food > group.population * 0.9 ? 0.85 : 0, 15, ['tools'])
  }
  if (tick >= 12000 && has('tools')) {
    practice('trade', (coastal ? 0.57 : 0.32) + (group.food > group.population ? 0.53 : 0), 14, ['tools'])
    practice('engineering', buildings.includes('village') ? 0.9 : 0.2, 24, ['shelter'])
  }
  if (tick >= 15000 && has('engineering')) {
    practice('power', buildings.includes('town') ? 0.95 : 0, 16, ['engineering'])
    practice('transport', 0.38 + Math.min(0.65, society.trips / 8), 20, ['engineering'])
  }
  if (skills.length === 0 && Object.keys(experience).length === 0) return group
  return { ...group, society: { ...society, skills }, development: { ...development, experience } }
}

function waterworksSite(map: WorldMap, home: number) {
  for (const source of [home, ...map.cells[home].neighbors]) {
    const cell = map.cells[source]
    const outlet = cell.downstream
    if (cell.river && isDry(map, source) && outlet !== null && cell.neighbors.includes(outlet)
      && map.cells[outlet].height < cell.height) return { source, outlet }
  }
}

export function build(group: DevelopedSettlement, map: WorldMap, tick: number, log: Chronicle): DevelopedSettlement {
  if (group.population === 0 || group.cellId !== group.home || group.nextCellId !== null
    || !isDry(map, group.home) || (tick + group.foragePhase) % 24 !== 0) return group
  const { society, development } = group
  const home = map.cells[group.home]
  let materials = development.materials
  let waterworks = society.waterworks
  const buildings = [...society.buildings]
  function construct(building: Building, cost: number, reason: string, skill?: Skill, cellId = group.home) {
    if (materials < cost || buildings.includes(building) || (skill && !society.skills.includes(skill))) return false
    materials -= cost
    buildings.push(building)
    log.record({ kind: `build-${building}`, participants: [group.tribeId], cellId,
      title: buildingNames[building], reason }, skill ? [`learn-${skill}`] : [])
    return true
  }
  construct('hearth', 3, 'Постоянный очаг согревает людей у стоянки.', 'fire')
  construct('hut', 5, 'Долговечные жилища укрывают семьи от ветра и снега.', 'shelter')
  if (home.freshWater || (society.local.rain > 0.5 && home.food > 0.5)) {
    const cleared = home.biome === 'forest'
    const planted = construct('field', 9, cleared ? 'У поселения расчистили землю под посев.' : 'Община разбила поля там, где хватает воды.', 'farming')
    if (planted && cleared) log.record({ kind: 'clearing', participants: [group.tribeId], cellId: group.home,
      title: 'Вырубка под поля', reason: 'Лес расчистили, чтобы выращивать пищу рядом с поселением.' }, ['learn-farming'])
  }
  if (home.biome === 'grass' || home.biome === 'desert' || home.food > 0.73) {
    construct('pasture', 7, 'Стада дают пищу рядом с поселением даже при неурожае.', 'herding')
  }
  construct('granary', 9, 'Избыток пищи сохраняют на время непогоды и переходов.', 'storage')
  if (buildings.includes('hut') && group.population >= 27 && tick >= 9000) {
    construct('village', 12, 'Вокруг постоянных жилищ выросла деревня.')
  }
  if (buildings.includes('village') && group.population >= 36) {
    construct('town', 20, 'Постоянные запасы и работа ремесленников позволили деревне вырасти.', 'engineering')
  }
  const site = waterworks ?? waterworksSite(map, group.home)
  if (site && map.cells[site.source].river && isDry(map, site.source)) {
    const canal = buildings.includes('field') && construct('canal', 10,
      'Канал отводит излишек воды и помогает полям пережить сухой сезон.', 'engineering', site.source)
    const dam = buildings.includes('town') && construct('dam', 26,
      'Плотина у стока удерживает воду для полей и даёт энергию.', 'power', site.source)
    if (canal || dam) waterworks = site
  }
  if (buildings.includes('town')) {
    construct('plant', 26, 'Электростанция снабжает мастерские и зажигает огни на улицах.', 'power')
    if (buildings.includes('plant') && group.population >= 42) {
      construct('city', 22, 'Энергия и транспорт позволили объединить городские кварталы.', 'transport')
    }
  }
  return materials === development.materials ? group
    : { ...group, society: { ...society, buildings, waterworks }, development: { ...development, materials } }
}

const buildingNames: Record<Building, string> = {
  camp: 'Стоянка', hearth: 'Очаг', hut: 'Жилища', field: 'Поля', pasture: 'Пастбище', granary: 'Амбар',
  village: 'Деревня', port: 'Порт', town: 'Городок', canal: 'Канал', dam: 'Плотина', plant: 'Электростанция', city: 'Город',
}
