import { calc192 } from "./mod192"
export interface Node193 {
  id: number
  tag: string
  score: number
}

export type Formatter193 = (v: number) => string

export function calc193(x: number): number {
  const base: number = calc192(x) + 193
  return base
}

export function buildNode193(seed: number): Node193 {
  return { id: 193, tag: "large-193", score: calc193(seed) }
}
