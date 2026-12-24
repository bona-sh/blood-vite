import { calc56 } from "./mod56"
export interface Node57 {
  id: number
  tag: string
  score: number
}

export type Formatter57 = (v: number) => string

export function calc57(x: number): number {
  const base: number = calc56(x) + 57
  return base
}

export function buildNode57(seed: number): Node57 {
  return { id: 57, tag: "large-57", score: calc57(seed) }
}
