import { calc97 } from "./mod97"
export interface Node98 {
  id: number
  tag: string
  score: number
}

export type Formatter98 = (v: number) => string

export function calc98(x: number): number {
  const base: number = calc97(x) + 98
  return base
}

export function buildNode98(seed: number): Node98 {
  return { id: 98, tag: "large-98", score: calc98(seed) }
}
