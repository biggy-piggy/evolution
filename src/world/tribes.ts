import { randomStream } from './random'

const emblems = [
  'sun', 'wave', 'flame', 'mountain', 'feather', 'moon', 'pine', 'flower',
  'star', 'fish', 'peak', 'eye', 'reed', 'shell', 'wing',
] as const
const colors = [
  '#ffc629', '#28e2d5', '#ff7957', '#be83ee', '#67aaff', '#f8eaca', '#97df61', '#f991c7',
  '#89eaff', '#ffa448', '#c4b8ff', '#fc627c', '#44d68d', '#d2db60', '#69bfc8',
]
export const maxTribes = emblems.length
const original = ['aru', 'neya', 'toro', 'kai', 'siv'] as const
export type TribeId = typeof original[number] | `p${number}`

// Fictional names. Each row has a different sound, each column a distinct
// emblem. Keep existing entries in place: the row and column identify a people in saves.
const names = [
  ['Вельды', 'Остеры', 'Арвики', 'Тирны', 'Лювены', 'Норды', 'Брены', 'Элдары', 'Вирны', 'Ровены', 'Мейры', 'Скальды', 'Дальцы', 'Руаны', 'Вальды'],
  ['Ханзу', 'Мирё', 'Циньхо', 'Акири', 'Юнсэ', 'Рэнка', 'Сайто', 'Лэйшу', 'Канри', 'Тайхо', 'Суми', 'Нари', 'Кёран', 'Тэнли', 'Шаоюй'],
  ['Тлаки', 'Оцтли', 'Текуа', 'Ацлан', 'Ицама', 'Коатли', 'Точа', 'Мицаль', 'Шочин', 'Кецаль', 'Теноч', 'Тлалуа', 'Акатль', 'Оцома', 'Яцтек'],
  ['Амари', 'Джало', 'Кемба', 'Мави', 'Занга', 'Оруму', 'Лумба', 'Ндари', 'Сефу', 'Имбала', 'Тангу', 'Киндо', 'Моси', 'Бангу', 'Денга'],
  ['Араки', 'Моана', 'Рауи', 'Теава', 'Хинаи', 'Мануа', 'Ваори', 'Аотеа', 'Кайло', 'Ранги', 'Таума', 'Охина', 'Наулу', 'Фаруа', 'Понаи'],
  ['Сахри', 'Мазин', 'Халеф', 'Надим', 'Рашун', 'Самар', 'Зайри', 'Азмар', 'Шакир', 'Касим', 'Фарес', 'Тарук', 'Ясмин', 'Нури', 'Зафар'],
  ['Куруны', 'Ярги', 'Алтаи', 'Саяры', 'Кеши', 'Тургай', 'Эркэн', 'Орду', 'Тумэны', 'Ургут', 'Барги', 'Сарги', 'Тархи', 'Тэнгэ', 'Арганы'],
  ['Инти', 'Уайра', 'Часки', 'Килья', 'Апури', 'Канча', 'Сунку', 'Пукара', 'Иллапу', 'Яку', 'Сайри', 'Кеча', 'Айни', 'Миска', 'Чиму'],
]

function identity(name: string, slot: number) {
  return { name, emblem: emblems[slot], color: colors[slot] }
}

function peopleId(row: number, slot: number): TribeId {
  return `p${row * maxTribes + slot}`
}

export const tribes = Object.fromEntries([
  ...['Ару', 'Нэя', 'Торо', 'Кай', 'Сив'].map((name, slot) => [original[slot], identity(name, slot)]),
  ...names.flatMap((row, i) => row.map((name, slot) => [peopleId(i, slot), identity(name, slot)])),
]) as Readonly<Record<TribeId, ReturnType<typeof identity>>>

// Preserve the four published story links and their outcomes. New worlds use v3.
export function generatorFor(seed: string) {
  if (seed === 'eyra') return 1
  return ['9', '20', '70'].includes(seed) ? 2 : 3
}

export function rosterFor(seed: string, version: number): readonly TribeId[] {
  if (version < 3) return original
  const random = randomStream(seed, 'peoples', 0)
  const count = 5 + Math.floor(random() * (maxTribes - 4))
  const slots = [...emblems.keys()]
  const styles: number[] = []
  const take = (pool: number[]) => pool.splice(Math.floor(random() * pool.length), 1)[0]
  return Array.from({ length: count }, () => {
    if (!styles.length) styles.push(...names.keys())
    return peopleId(take(styles), take(slots))
  })
}
