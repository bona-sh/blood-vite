import { calc162 } from "./mod162"
export interface Node163 {
  id: number
  tag: string
  score: number
}

export type Formatter163 = (v: number) => string

export function calc163(x: number): number {
  const base: number = calc162(x) + 163
  return base
}

export function buildNode163(seed: number): Node163 {
  return { id: 163, tag: "large-163", score: calc163(seed) }
}
