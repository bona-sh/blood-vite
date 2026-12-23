import { calc95 } from "./mod95"
export interface Node96 {
  id: number
  tag: string
  score: number
}

export type Formatter96 = (v: number) => string

export function calc96(x: number): number {
  const base: number = calc95(x) + 96
  return base
}

export function buildNode96(seed: number): Node96 {
  return { id: 96, tag: "large-96", score: calc96(seed) }
}
