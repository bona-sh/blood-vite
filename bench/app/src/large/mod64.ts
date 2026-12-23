import { calc63 } from "./mod63"
export interface Node64 {
  id: number
  tag: string
  score: number
}

export type Formatter64 = (v: number) => string

export function calc64(x: number): number {
  const base: number = calc63(x) + 64
  return base
}

export function buildNode64(seed: number): Node64 {
  return { id: 64, tag: "large-64", score: calc64(seed) }
}
