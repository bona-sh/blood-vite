import { calc14 } from "./mod14"
export interface Node15 {
  id: number
  tag: string
  score: number
}

export type Formatter15 = (v: number) => string

export function calc15(x: number): number {
  const base: number = calc14(x) + 15
  return base
}

export function buildNode15(seed: number): Node15 {
  return { id: 15, tag: "large-15", score: calc15(seed) }
}
