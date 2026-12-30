const beginnings = [
  'Ал', 'Ар', 'Ве', 'Да', 'Ил', 'Ка', 'Ла', 'Ле', 'Лу', 'Ма', 'Ми', 'Не',
  'Но', 'Ол', 'Ре', 'Са', 'Се', 'Та', 'Те', 'Ул', 'Фа', 'Эл', 'Эс', 'Юн',
]
const endings = [
  'вера', 'дала', 'дель', 'зар', 'лена', 'лора', 'мар', 'мира', 'мора', 'нара', 'нель', 'нори',
  'рия', 'рида', 'рис', 'сана', 'сара', 'тар', 'тера', 'тона', 'фира', 'эла', 'эль', 'юра',
]

export function worldName(seed: string): string {
  if (seed === 'eyra') return 'Эйра'

  let value = 0
  for (let index = 0; index < seed.length; index += 1) {
    value = Math.imul(value, 31) + seed.charCodeAt(index) | 0
  }
  const number = value >>> 0
  return beginnings[number % beginnings.length] + endings[Math.floor(number / beginnings.length) % endings.length]
}
