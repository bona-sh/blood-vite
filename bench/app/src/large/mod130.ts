import { calc129 } from "./mod129"
export interface Node130 {
  id: number
  tag: string
  score: number
}

export type Formatter130 = (v: number) => string

export function calc130(x: number): number {
  const base: number = calc129(x) + 130
  return base
}

export function buildNode130(seed: number): Node130 {
  return { id: 130, tag: "large-130", score: calc130(seed) }
}
