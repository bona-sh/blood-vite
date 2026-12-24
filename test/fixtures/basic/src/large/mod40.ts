import { calc39 } from "./mod39"
export interface Node40 {
  id: number
  tag: string
  score: number
}

export type Formatter40 = (v: number) => string

export function calc40(x: number): number {
  const base: number = calc39(x) + 40
  return base
}

export function buildNode40(seed: number): Node40 {
  return { id: 40, tag: "large-40", score: calc40(seed) }
}
