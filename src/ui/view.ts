import { create } from 'zustand'
import { tribes, type TribeId } from '../world/types'

interface View {
  selected: TribeId | null
  focusRequest: number
  orbitRequest: number
  zoomRequest: { direction: -1 | 1 } | null
}

export const useView = create<View>(() => ({
  selected: null,
  focusRequest: 0,
  orbitRequest: 0,
  zoomRequest: null,
}))

export function selectTribe(id: string) {
  if (!Object.hasOwn(tribes, id)) return
  useView.setState(state => ({ selected: id as TribeId, focusRequest: state.focusRequest + 1 }))
}

export function returnToOrbit() {
  useView.setState(state => ({
    selected: null,
    orbitRequest: state.orbitRequest + 1,
    zoomRequest: null,
  }))
}

export function zoomCamera(direction: -1 | 1) {
  useView.setState({ zoomRequest: { direction } })
}

export function resetPlaceCamera() {
  useView.setState(state => ({ orbitRequest: state.orbitRequest + 1, zoomRequest: null }))
}
