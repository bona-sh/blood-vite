import { calc109 } from "./mod109"
export interface Node110 {
  id: number
  tag: string
  score: number
}

export type Formatter110 = (v: number) => string

export function calc110(x: number): number {
  const base: number = calc109(x) + 110
  return base
}

export function buildNode110(seed: number): Node110 {
  return { id: 110, tag: "large-110", score: calc110(seed) }
}
