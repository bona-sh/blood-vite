import { compute3 } from "./mod3"
export interface Metric4 {
  id: number
  label: string
  value: number
}

export function compute4(n: number): number {
  return compute3(n) + 4
}

export function createMetric4(seed: number): Metric4 {
  return {
    id: 4,
    label: "module-4",
    value: compute4(seed),
  }
}
