export interface Metric1 {
  id: number
  label: string
  value: number
}

export function compute1(n: number): number {
  return n * 2 + 1
}

export function createMetric1(seed: number): Metric1 {
  return {
    id: 1,
    label: "module-1",
    value: compute1(seed),
  }
}
