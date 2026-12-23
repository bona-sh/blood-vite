import { calc190 } from "./mod190"
export interface Node191 {
  id: number
  tag: string
  score: number
}

export type Formatter191 = (v: number) => string

export function calc191(x: number): number {
  const base: number = calc190(x) + 191
  return base
}

export function buildNode191(seed: number): Node191 {
  return { id: 191, tag: "large-191", score: calc191(seed) }
}
