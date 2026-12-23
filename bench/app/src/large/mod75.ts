import { calc74 } from "./mod74"
export interface Node75 {
  id: number
  tag: string
  score: number
}

export type Formatter75 = (v: number) => string

export function calc75(x: number): number {
  const base: number = calc74(x) + 75
  return base
}

export function buildNode75(seed: number): Node75 {
  return { id: 75, tag: "large-75", score: calc75(seed) }
}
