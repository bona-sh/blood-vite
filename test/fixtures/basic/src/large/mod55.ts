import { calc54 } from "./mod54"
export interface Node55 {
  id: number
  tag: string
  score: number
}

export type Formatter55 = (v: number) => string

export function calc55(x: number): number {
  const base: number = calc54(x) + 55
  return base
}

export function buildNode55(seed: number): Node55 {
  return { id: 55, tag: "large-55", score: calc55(seed) }
}
