import { calc25 } from "./mod25"
export interface Node26 {
  id: number
  tag: string
  score: number
}

export type Formatter26 = (v: number) => string

export function calc26(x: number): number {
  const base: number = calc25(x) + 26
  return base
}

export function buildNode26(seed: number): Node26 {
  return { id: 26, tag: "large-26", score: calc26(seed) }
}
