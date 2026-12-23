import { calc40 } from "./mod40"
export interface Node41 {
  id: number
  tag: string
  score: number
}

export type Formatter41 = (v: number) => string

export function calc41(x: number): number {
  const base: number = calc40(x) + 41
  return base
}

export function buildNode41(seed: number): Node41 {
  return { id: 41, tag: "large-41", score: calc41(seed) }
}
