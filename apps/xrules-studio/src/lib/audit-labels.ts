// What an entry of the change history says, for every action the server writes. A new action without a label here still reads as words.
const LABEL: Record<string, string> = {
  // approvals
  'review.submit': 'Submitted for approval', 'review.approved': 'Approved', 'review.rejected': 'Rejected', 'review.signoff': 'Signed off',
  'review.withdraw': 'Withdrew request', 'review.comment': 'Commented on a request', 'review.cases': 'Ran the test cases of a request', 'review.not_done': 'Approved change could not be applied',
  // products
  'product.create': 'Created product', 'product.update': 'Edited product', 'product.steps': 'Changed the steps of a product', 'product.assign': 'Moved to another product',
  'product.baseline': 'Kept version of product', 'product.approve': 'Approved product', 'product.remove': 'Deleted product', 'topic.restore': 'Restored product', 'topic.cases.run': 'Ran cases',
  // rules, flows, cases, the library
  'rule.create': 'Created rule', 'rule.update': 'Edited rule', 'rule.publish': 'Put rule live', 'rule.delete': 'Deleted rule', 'rule.restore': 'Restored rule', 'rule.restore_version': 'Went back to an older rule version',
  'rule.discard_draft': 'Discarded rule draft', 'rule.lock': 'Locked rule', 'rule.unlock': 'Unlocked rule', 'rule.cases.run': 'Ran cases', 'scorecard.new_version': 'New scorecard version', 'scorecard.create': 'Created scorecard', 'scorecard.version': 'Saved scorecard version', 'scorecard.approve': 'Approved scorecard version', 'scorecard.reject': 'Rejected scorecard version',
  'flow.create': 'Created flow', 'flow.update': 'Edited flow', 'flow.publish': 'Put flow live', 'flow.delete': 'Deleted flow', 'flow.restore': 'Restored flow', 'flow.archive': 'Archived flow',
  'flow.challenger': 'Changed the challenger of a flow', 'flow.success': 'Flow ran',
  'case.create': 'Created case', 'case.update': 'Edited case', 'suite.create': 'Created test suite', 'suite.update': 'Edited test suite', 'suite.remove': 'Removed test suite',
  'case.import': 'Imported cases', 'case.remove': 'Removed case', 'case.restore': 'Restored case',
  'case.from_decisions': 'Saved decisions as cases', 'case.clean': 'Removed cases of old decisions',
  'library.move': 'Made shared rule', 'library.use': 'Used shared rule in a product', 'library.take': 'Took newer version of shared rule', 'library.link': 'Changed how a shared rule is followed',
  'library.line': 'Changed a line of a shared rule', 'library.rename': 'Renamed shared rule',
  // data and settings
  'word.create': 'Added field', 'word.update': 'Edited field', 'word.remove': 'Removed field', 'word.import': 'Imported fields', 'word.value_add': 'Added value to a field',
  'list.create': 'Added list', 'list.update': 'Edited list', 'list.remove': 'Removed list', 'list.restore': 'Restored list',
  'reason.create': 'Added reason', 'reason.update': 'Edited reason', 'reason.remove': 'Removed reason', 'reason.import': 'Imported reasons',
  'setting.create': 'Added product setting', 'setting.update': 'Edited product setting', 'setting.remove': 'Removed product setting', 'setting.restore': 'Restored product setting',
  'live_param.request': 'Requested live setting change', 'live_param.apply': 'Live setting change applied', 'live_param.waits': 'Live setting change waits for the end of a freeze', 'live_param.tunable': 'Changed which settings are live settings',
  'limit.create': 'Added limit', 'limit.update': 'Edited limit', 'limit.discard': 'Took back a change of a limit', 'limit.remove': 'Removed limit', 'limit.live': 'Put limit live', 'limit.end': 'Ended limit',
  'segment.create': 'Added segment', 'segment.update': 'Edited segment', 'segment.delete': 'Deleted segment',
  // models
  'model.create': 'Created model', 'model.import': 'Imported model', 'model.train': 'Trained model', 'model.update': 'Edited model', 'model.gate': 'Changed limits of a model', 'model.input_map': 'Changed inputs of a model',
  'model.snapshot': 'Took model snapshot', 'model.signoff': 'Signed off model version', 'model.publish': 'Put model version live', 'model.reject': 'Rejected model version', 'model.delete': 'Deleted model',
  // releases and environments
  'release.create': 'Created release', 'release.revoke': 'Revoked release', 'release.restore': 'Undid revoke', 'release.rollback': 'Rolled back', 'release.promote': 'Promoted release', 'rollback.request': 'Requested rollback',
  'environment.pin': 'Set release in environment', 'environment.create': 'Added environment', 'environment.remove': 'Removed environment', 'env.values': 'Changed values of an environment',
  'bundle.import': 'Imported bundle', 'bundle.publish': 'Published bundle', 'project.import': 'Imported project', 'project.restore': 'Restored project', 'evidence.export': 'Exported evidence pack',
  // release units
  'unit.classify': 'Changed unit contents', 'unit.release.create': 'Created release of a unit', 'unit.release.approve': 'Approved unit release',
  'unit.activate.request': 'Asked to put a release live', 'unit.activate.scheduled': 'Scheduled a release to go live', 'unit.activate.held': 'A scheduled release waits for the end of a freeze', 'unit.activate.failed': 'A scheduled release did not go live', 'unit.activate.replaced': 'A scheduled release was replaced', 'unit.activate.cancelled': 'Cancelled a scheduled go-live', 'unit.activate': 'Put unit release live', 'unit.smoke': 'Ran smoke check',
  'unit.canary.start': 'Started a partial rollout', 'unit.canary-complete': 'Finished a partial rollout', 'unit.rollback.request': 'Requested unit rollback', 'unit.rollback': 'Rolled back unit', 'unit.auto-rollback': 'Unit rolled back by its checks', 'unit.auto-rollback.failed': 'A unit could not be rolled back by its checks',
  'unit.export': 'Exported unit', 'unit.import.dry-run': 'Checked a unit import', 'unit.import.apply': 'Imported unit', 'unit.shared.send-to-all': 'Sent shared unit to all products',
  // go-live checks, champion / challenger
  'outcomes.upload': 'Uploaded outcomes',
  'gate.config': 'Changed go-live thresholds', 'gate.run': 'Ran go-live checks', 'gate.submitted': 'Submitted for go-live', 'gate.signoff': 'Signed off go-live', 'gate.drill': 'Recorded rollback drill', 'gate.loadtest': 'Recorded load test',
  'experiment.create': 'Started champion / challenger', 'experiment.change': 'Changed champion / challenger', 'experiment.remove': 'Removed champion / challenger',
  'experiment.request.split': 'Asked to change the share of a challenger', 'experiment.request.pause': 'Asked to pause a challenger', 'experiment.request.promote': 'Asked to make the challenger the champion', 'experiment.request.rollback': 'Asked to go back to the earlier champion',
  'experiment.split.approved': 'Share of a challenger changed', 'experiment.pause.approved': 'Challenger paused', 'experiment.promote.approved': 'Challenger became the champion', 'experiment.rollback.approved': 'Went back to the earlier champion',
  'split.request': 'Asked to change the shares of a rule', 'split.approved': 'Shares of a rule changed',
  // beside the system a product replaces, and the import of its rules
  'shadow.baseline': 'Set the baseline of the old system', 'migration.signoff': 'Signed off an import',
  // integration
  'api.create': 'Created API', 'api.update': 'Edited API', 'api.draft': 'Edited API draft', 'api.draft_discard': 'Discarded API draft', 'api.publish': 'Published API', 'api.delete': 'Deleted API', 'api_spec.restore': 'Restored API',
  'operation.create': 'Added API operation', 'operation.update': 'Edited API operation', 'operation.move': 'Moved API operation', 'operation.delete': 'Deleted API operation', 'api_key.delete': 'Deleted API key',
  'api_key.create': 'Added API key', 'api_key.update': 'Edited API key', 'api_key.rotate': 'Replaced API key',
  'connection.create': 'Added connection', 'connection.update': 'Edited connection', 'connection.delete': 'Deleted connection', 'connection.reveal': 'Looked at the secret of a connection', 'trigger.run': 'Ran trigger',
  'alert.create': 'Added alert', 'alert.update': 'Edited alert', 'alert.delete': 'Deleted alert',
  'webhook.create': 'Added webhook', 'webhook.update': 'Edited webhook', 'webhook.delete': 'Deleted webhook', 'webhook.test': 'Sent a test to a webhook', 'webhook.resend': 'Sent a webhook message again',
  'dataset.create': 'Added data set', 'dataset.update': 'Edited data set', 'dataset.delete': 'Deleted data set',
  'dataset.from_decisions': 'Saved decisions as a data set', 'dataset.clean': 'Removed old decisions from a data set', 'dataset.sample': 'Took a sample as a data set',
  // projects
  'project.create': 'Created project', 'project.update': 'Edited project', 'project.delete': 'Deleted project',
  'project.freeze': 'Froze the rules of a project', 'project.unfreeze': 'Ended the freeze of a project',
  'project.member.add': 'Gave a role in the project', 'project.member.update': 'Changed a role in the project', 'project.member.remove': 'Took away a role in the project',
  // people, sign-in, safety
  'member.add': 'Added member', 'member.update': 'Changed member role', 'member.remove': 'Removed member', 'access.update': 'Changed teams and permissions', 'access.model': 'Changed areas and actions',
  'user.invite': 'Invited person', 'user.reset_link': 'Made password reset link', 'user.remove_from_tenant': 'Removed person from organization', 'user.restore_to_tenant': 'Restored person to organization',
  'auth.act_as.start': 'Started acting as another user', 'auth.act_as.end': 'Returned from act-as', 'auth.sso.login': 'Signed in with single sign-on', 'auth.connector.login': 'Signed in from the portal', 'auth.connector.refused': 'Sign-in from the portal refused',
  'system.sso.update': 'Changed identity provider', 'system.connector.update': 'Changed sign-in connector', 'operator.add': 'Added operator', 'operator.invite': 'Invited operator', 'operator.remove': 'Removed operator',
  'tenant.create': 'Created organization', 'tenant.update': 'Edited organization', 'tenant.apps.update': 'Changed who sees which app', 'tenant.ai_models.update': 'Changed AI models', 'tenant.promotion_path.update': 'Changed promotion path',
  'tenant.testing.update': 'Changed testing settings', 'tenant.approval_days': 'Changed when approvals are due', 'tenant.api_key_days': 'Changed how long API keys may last', 'tenant.time_zone': 'Changed the time zone', 'tenant.decisions_keep': 'Changed how long decisions are kept',
  'decisions.cleaned': 'Removed old decisions', 'decisions.delete': 'Deleted decisions', 'tenant.approval_on.kept_live': 'Approval turned on, live items kept',
  'tenant.safety.requireApproval': 'Turned approval on or off', 'tenant.safety.testingMode': 'Turned testing mode on or off', 'tenant.safety.allowActAs': 'Turned acting as another user on or off',
  'tenant.safety.actAsApprovalsCount': 'Changed whether approvals while acting count', 'tenant.safety.useTeams': 'Changed whether teams decide rights',
  'tenant.enter.request': 'Operator asked to enter', 'tenant.enter.approve': 'Allowed operator to enter', 'tenant.enter': 'Operator entered', 'tenant.enter.expired': 'Access of operator ran out', 'tenant.exit': 'Operator left',
  'emergency.fix': 'Emergency fix in PROD', 'emergency.revert': 'Emergency revert in PROD', 'breakglass.configure': 'Changed break-glass',
  'fixsession.request': 'Asked for a fix session', 'fixsession.confirm': 'Confirmed fix session', 'fixsession.start': 'Started fix session', 'fixsession.end': 'Ended fix session', 'fixsession.expired': 'Fix session ran out of time', 'fixsession.summary': 'Fix session summary',
  'cowork.draft': 'Drafted with assistant', 'cowork.apply': 'Applied assistant draft',
};
/** Codes without a label read as words, never as dotted codes. */
export const auditLabel = (code: string): string => {
  if (Object.prototype.hasOwnProperty.call(LABEL, code)) return LABEL[code];
  const t = String(code || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim().toLowerCase();
  return t ? t[0].toUpperCase() + t.slice(1) : '—';
};
export const hasAuditLabel = (code: string): boolean => Object.prototype.hasOwnProperty.call(LABEL, code);
