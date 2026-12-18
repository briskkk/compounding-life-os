// Server Actions 统一出口（按领域拆分于 ./actions/*，保持既有调用方导入兼容）
export type { ActionResult } from './actions/shared'

export {
  saveAllocationTargets,
  saveStrategyTargets,
  clearStrategyTargets,
  createCashPlan,
  deleteCashPlan,
  createInvestmentPlan,
  createInvestmentPlanBatch,
  updateInvestmentPlan,
  endInvestmentPlan,
  recordInvestmentPlanBuys,
  recordInvestmentPlanNoBuyWindow,
  revokeInvestmentPlanNoBuyReview,
} from './actions/planning'

export {
  saveFundTradePolicy,
  deleteFundTradePolicy,
  checkSplitAnnouncements,
  confirmDiscoveredSplit,
  createCorporateAction,
  reverseCorporateAction,
  runMarketQualityCheck,
  recordAccountReconciliation,
  savePortfolioReview,
} from './actions/operations'

export {
  createTransaction,
  reverseTransaction,
  previewFundOfficialNav,
  confirmFundOfficialNav,
  confirmFundSettlement,
  importTransactions,
} from './actions/transactions'

export {
  createAccount,
  updateAccountSettlement,
  createAsset,
  updateAsset,
  correctGoldQuantity,
  updateAssetClassifications,
  deleteAsset,
  createLiability,
  addLiabilityEntry,
} from './actions/accounts'

export {
  createGoal,
  updateGoal,
  deleteGoal,
  applyGoalScenario,
  previewGoalScenario,
  upsertSavingsEntry,
} from './actions/goals'

export type { MarketRefreshSummary } from './actions/market'
export {
  refreshCurrentPrices,
  refreshPrices,
  rebuildDerivedSnapshots,
} from './actions/market'
