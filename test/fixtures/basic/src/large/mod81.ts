import { calc80 } from "./mod80"
export interface Node81 {
  id: number
  tag: string
  score: number
}

export type Formatter81 = (v: number) => string

export function calc81(x: number): number {
  const base: number = calc80(x) + 81
  return base
}

export function buildNode81(seed: number): Node81 {
  return { id: 81, tag: "large-81", score: calc81(seed) }
}
