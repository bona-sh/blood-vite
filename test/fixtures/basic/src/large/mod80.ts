import { calc79 } from "./mod79"
export interface Node80 {
  id: number
  tag: string
  score: number
}

export type Formatter80 = (v: number) => string

export function calc80(x: number): number {
  const base: number = calc79(x) + 80
  return base
}

export function buildNode80(seed: number): Node80 {
  return { id: 80, tag: "large-80", score: calc80(seed) }
}
