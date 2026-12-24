import { calc83 } from "./mod83"
export interface Node84 {
  id: number
  tag: string
  score: number
}

export type Formatter84 = (v: number) => string

export function calc84(x: number): number {
  const base: number = calc83(x) + 84
  return base
}

export function buildNode84(seed: number): Node84 {
  return { id: 84, tag: "large-84", score: calc84(seed) }
}
