import { calc94 } from "./mod94"
export interface Node95 {
  id: number
  tag: string
  score: number
}

export type Formatter95 = (v: number) => string

export function calc95(x: number): number {
  const base: number = calc94(x) + 95
  return base
}

export function buildNode95(seed: number): Node95 {
  return { id: 95, tag: "large-95", score: calc95(seed) }
}
