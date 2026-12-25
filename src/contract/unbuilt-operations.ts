/**
 * The operations in `contracts/channel-api.yaml` that are not built yet. They have no route.
 *
 * The ticket that builds an operation adds its HTTP test in `test/http/operations/` and takes
 * it off this list. A test fails while an operation is both tested and listed, or neither.
 */
export const UNBUILT_OPERATIONS: readonly string[] = [
  'getExport',
  'eraseMe',
  'linkChat',
  'getChat',
  'migrateChat',
  'unlinkChat',
  'createGroup',
  'getGroup',
  'renameGroup',
  'getInviteCode',
  'rotateInviteCode',
  'setGroupOwner',
  'createChatLinkCode',
  'joinGroup',
  'leaveGroup',
  'addPlaceholderMember',
  'renameMember',
  'removeMember',
  'createClaimCode',
  'listCategories',
  'createCategory',
  'renameCategory',
  'deleteCategory',
  'deleteAccount',
  'createTransaction',
  'getTransaction',
  'replaceTransaction',
  'deleteTransaction',
  'getGroupBalances',
  'getMyBalances',
  'getGroupCategoryTotals',
  'getMyCategoryTotals',
  'getGroupMemberSpending',
  'leaseNotifications',
  'renewNotificationLeases',
  'ackNotifications',
];
