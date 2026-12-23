import { calc55 } from "./mod55"
export interface Node56 {
  id: number
  tag: string
  score: number
}

export type Formatter56 = (v: number) => string

export function calc56(x: number): number {
  const base: number = calc55(x) + 56
  return base
}

export function buildNode56(seed: number): Node56 {
  return { id: 56, tag: "large-56", score: calc56(seed) }
}
