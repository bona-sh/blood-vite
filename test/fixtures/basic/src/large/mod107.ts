import { calc106 } from "./mod106"
export interface Node107 {
  id: number
  tag: string
  score: number
}

export type Formatter107 = (v: number) => string

export function calc107(x: number): number {
  const base: number = calc106(x) + 107
  return base
}

export function buildNode107(seed: number): Node107 {
  return { id: 107, tag: "large-107", score: calc107(seed) }
}
