import { calc121 } from "./mod121"
export interface Node122 {
  id: number
  tag: string
  score: number
}

export type Formatter122 = (v: number) => string

export function calc122(x: number): number {
  const base: number = calc121(x) + 122
  return base
}

export function buildNode122(seed: number): Node122 {
  return { id: 122, tag: "large-122", score: calc122(seed) }
}
