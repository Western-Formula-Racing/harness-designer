/**
 * Whether a wire with no length typed for it is cut to the sum of its branches.
 *
 * Off for now: only the Length column of the pin tables says what a wire is cut
 * to, and one with nothing readable there has no length in any list. The lengths
 * of the branches stay in the drawing, which they still dimension and scale, and
 * `RoutedWire.branchMm` still has their sum. Turned on, Check compares the two.
 */
export const CUT_FROM_BRANCHES: boolean = false;
