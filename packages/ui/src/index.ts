/**
 * @nova/ui — the design system: tokens, primitives, and charts.
 *
 * The stylesheets are the other half of this package and they are imported by path
 * (`@nova/ui/styles.css`) from the consuming app's root layout, because Next only
 * serves global CSS from there. Components carry class names; the class names carry
 * the visual decisions; the visual decisions read tokens. Nothing here hard-codes a
 * colour, which is what lets one Badge render on the dark landing and in the light
 * dashboard.
 *
 * Design direction: MASTER-PLAN.md section 7.1.
 */

export const PACKAGE_NAME = '@nova/ui' as const

export {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHead,
  EmptyState,
  Field,
  Glyph,
  Skeleton,
  StatTile,
  TableSkeleton,
  TileSkeleton,
  cx,
  linkButtonClass,
} from './primitives/core'
export type {
  ButtonProps,
  ButtonSize,
  ButtonTone,
  GlyphName,
  LinkButtonProps,
  Tone,
} from './primitives/core'

export { ConfirmAction } from './primitives/confirm'
export type { ConfirmActionProps } from './primitives/confirm'

export {
  BarSeries,
  ChartFrame,
  Donut,
  HourHeat,
  Legend,
  OTHER_COLOUR,
  RankedBars,
  SERIES_COLOURS,
  Sparkline,
  niceMax,
  seriesColour,
} from './charts/charts'
export type { BarSeriesProps, Series } from './charts/charts'
