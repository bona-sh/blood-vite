import { calc69 } from "./mod69"
export interface Node70 {
  id: number
  tag: string
  score: number
}

export type Formatter70 = (v: number) => string

export function calc70(x: number): number {
  const base: number = calc69(x) + 70
  return base
}

export function buildNode70(seed: number): Node70 {
  return { id: 70, tag: "large-70", score: calc70(seed) }
}
