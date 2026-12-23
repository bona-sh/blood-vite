import { compute10 } from "./mod10"
export interface Metric11 {
  id: number
  label: string
  value: number
}

export function compute11(n: number): number {
  return compute10(n) + 11
}

export function createMetric11(seed: number): Metric11 {
  return {
    id: 11,
    label: "module-11",
    value: compute11(seed),
  }
}
