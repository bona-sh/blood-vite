import { compute8 } from "./mod8"
export interface Metric9 {
  id: number
  label: string
  value: number
}

export function compute9(n: number): number {
  return compute8(n) + 9
}

export function createMetric9(seed: number): Metric9 {
  return {
    id: 9,
    label: "module-9",
    value: compute9(seed),
  }
}
