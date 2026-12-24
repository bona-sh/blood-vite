import { calc167 } from "./mod167"
export interface Node168 {
  id: number
  tag: string
  score: number
}

export type Formatter168 = (v: number) => string

export function calc168(x: number): number {
  const base: number = calc167(x) + 168
  return base
}

export function buildNode168(seed: number): Node168 {
  return { id: 168, tag: "large-168", score: calc168(seed) }
}
