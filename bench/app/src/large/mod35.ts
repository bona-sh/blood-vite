import { calc34 } from "./mod34"
export interface Node35 {
  id: number
  tag: string
  score: number
}

export type Formatter35 = (v: number) => string

export function calc35(x: number): number {
  const base: number = calc34(x) + 35
  return base
}

export function buildNode35(seed: number): Node35 {
  return { id: 35, tag: "large-35", score: calc35(seed) }
}
