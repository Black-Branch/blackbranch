/** Two community order keys by code point — THE comparison for the order of the community's rooms,
 *  everywhere it is read (the channel list, the Forums tab), and the one Matrix uses for
 *  m.space.child `order` and the panel's SQL uses (COLLATE "C"). `<` on strings compares UTF-16 code
 *  units, which for the printable ASCII an order key is made of IS code-point order: "Zz" < "a0" <
 *  "a1". Never localeCompare: that puts "a0" before "Zz". Task 84. */
export function compareOrderKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
