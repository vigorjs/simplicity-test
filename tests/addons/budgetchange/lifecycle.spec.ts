import { expect } from '@playwright/test';
import { test } from './fixtures';
import { BudgetChangeCredentialKey as Actor, BudgetChangeCreateScenario, createBudgetChangeProposal, loginBudgetChange, assertBudgetChangeVisibleInList, assertCurrentApproval, openBudgetChangeProposalFromNotification, submitBudgetChangeApprovalAction, assertBudgetChangeNotificationReadState, assertBudgetChangeNotification, closeBudgetChangeProposal, gotoWithRetries, getBudgetChangeNotifications, createBudgetChangeDelegation, getCurrentBudgetChangeUserId, expireBudgetChangeDelegation } from './helpers';

test.use({actionTimeout:15_000,navigationTimeout:30_000});

test.skip(({ browserName }) => browserName !== 'chromium', 'Run mutating workflows once on Chromium.');
test.setTimeout(1_200_000);
const common: Array<[Actor, string]> = [['eng_manager','Engineering Manager'], ['gm_planning_coordination','GM of Planning & Coordination'], ['deputy_station_manager','Deputy Station Manager'], ['station_manager','Station Manager']];
const directors: Array<[Actor,string]> = [['finance_director','Finance Director'], ['president_director','President Director']];
const routes: Record<number, Array<[Actor,string]>> = {
  1: [...common, ['bjp_gm_finance','GM of F&A'], ['technical_director','Technical Director'], ...directors],
  2: [['bjp_gm_dept','Department General Manager'], ['bjp_gm_finance','GM of F&A'], directors[0]],
  3: [['act_manager','ACT Manager'], ...common, ...directors],
  4: [['act_manager','ACT Manager'], ...common, ...directors],
  5: [['act_manager','ACT Manager'], ...common],
  6: [['bjp_gm_dept','Department General Manager'], ['bjp_gm_finance','GM of F&A'], ...directors]
};
const task = (id: number, action: RegExp) => ({ proposalId: id, titleIncludes: action });
const approval = /Request For Approval:/i;
const revision = /Proposal Revision Requested:/i;

for (const flow of [1,2,3,4,5,6, 'DSM2', 'Delegated Station Manager', 'Delegated President Director'] as const) {
  test(`Flow ${flow}: independent routing, revision and Finance closure`, async ({ page }) => {
    const delegationRole = flow === 'Delegated Station Manager' ? 'Station Manager' : flow === 'Delegated President Director' ? 'President Director' : undefined;
    const delegateActor: Actor = delegationRole === 'President Director' ? 'finance_director' : 'deputy_station_manager';
    const id = typeof flow === 'string' ? 1 : flow;
    const bjp = id === 2 || id === 6;
    const direct = bjp || flow === 'DSM2';
    const creator: Actor = bjp ? 'applicant_dept_mgr_bjp' : flow === 'DSM2' ? 'applicant_dept_mgr_bjs_dsm2' : 'drafter_bjs';
    const steps = routes[id].map(([actor, role]) => [flow === 'DSM2' && actor === 'deputy_station_manager' ? 'deputy_station_manager_2' : actor, flow === 'DSM2' && role === 'Deputy Station Manager' ? 'Deputy Station Manager 2' : role] as [Actor,string]);
    await loginBudgetChange(page, creator);
    await gotoWithRetries(page, '/budgetchange/overall-budget');
    const budgetRow = page.locator('tbody tr').filter({ has: page.locator('td', { hasText: /^BJS$/ }) });
    const total = Number((await budgetRow.locator('td').nth(2).innerText()).replace(/[^0-9]/g, ''));
    expect(total, 'BJS budget must be configured').toBeGreaterThan(0);
    const delta = id === 3 ? Math.floor(total / 20) + 1 : id === 4 ? Math.floor(total / 20) : id === 2 || id === 5 ? 0 : 100;
    const scenario: BudgetChangeCreateScenario = { flowId:id, label:`Flow ${flow}`, applicant:creator, proposalType: id === 1 || bjp ? 'reimbursable' : 'non reimbursable', category:delta ? 'Increase or Decrease in the Company Budget' : 'Optimization in the Department Budget', coaCompany:id === 1 || bjp ? 'BJP' : 'BJS', originalAmount:1000, newAmount:1000+delta, expectedCurrentApproval:steps[0][1], ...(id === 3 || id === 4 ? {expectedBodWarning:id===3} : {}) };
    const proposal = await createBudgetChangeProposal(page, scenario, undefined, direct ? 'SUBMITTED' : 'SUBMITTED_TO_MANAGER');
    const saved = await assertBudgetChangeVisibleInList(page, proposal.title);
    expect(saved.overall_amount).toBe(delta);
    expect(saved.applicant?.domain.toLowerCase()).toBe(bjp ? 'pt-bjp' : 'pt-bjs');
    if (!direct) {
      await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
      await assertBudgetChangeVisibleInList(page, proposal.title);
      await openBudgetChangeProposalFromNotification(page, task(proposal.id, /Draft Review Required:/i));
      await submitBudgetChangeApprovalAction(page, 'APPROVED');
    }
    for (let index=0; index<steps.length; index++) {
      const [actor, role] = steps[index];
      await loginBudgetChange(page, actor);
      await assertBudgetChangeVisibleInList(page, proposal.title);
      const row = await assertCurrentApproval(page, proposal.title, { status:'WAPPR', ...(role === 'Department General Manager' ? {} : {currentApproval:role}), nextApproval: steps[index+1]?.[1] ?? '' });
      if (role === 'Department General Manager') {
        const department = row.applicant?.department;
        const expectedGm = department === 'HRGA' || department === 'CSR' ? 'GM of HRGA & CSR' : department === 'BDL' ? 'GM Biz Dev. & Logistics' : 'GM of F&A';
        expect(row.current_status?.approval_by).toBe(expectedGm);
      }
      if (role.startsWith('Deputy Station Manager')) {
        const wrongActor: Actor = actor === 'deputy_station_manager' ? 'deputy_station_manager_2' : 'deputy_station_manager';
        await loginBudgetChange(page, wrongActor);
        const notifications = await getBudgetChangeNotifications(page);
        expect(notifications.filter(n => n.proposal_id === proposal.id && n.is_need_action && !n.is_read)).toHaveLength(0);
        const response = await page.request.post(`/budgetchange/api/add-status?id=${proposal.id}`, {data:{status:'APPROVED',step_approval_id:4}});
        expect(response.status()).toBe(403);
        await gotoWithRetries(page, `/budgetchange/view-proposal?id=${proposal.id}`);
        await expect(page.locator('input[name="approval_action"]')).toHaveCount(0);
        await loginBudgetChange(page, actor);
      }
      let delegationId: number | undefined;
      if (role === delegationRole) {
        await loginBudgetChange(page, delegateActor);
        const delegateeId = await getCurrentBudgetChangeUserId(page);
        await loginBudgetChange(page, actor);
        const reason = `E2E delegation ${proposal.id}`;
        delegationId = await createBudgetChangeDelegation(page, {delegateeName:'E2E delegatee', delegateeId, reason});
        }
      try {
      if (delegationId) await loginBudgetChange(page, delegateActor);
      await openBudgetChangeProposalFromNotification(page, task(proposal.id, /(?:Delegated )?Request For Approval:/i));
      if (index === steps.length-1 && typeof flow === 'number') {
        await submitBudgetChangeApprovalAction(page, 'REVISE', 'E2E final approver revision');
        await loginBudgetChange(page, creator);
        await openBudgetChangeProposalFromNotification(page, task(proposal.id, revision));
        await expect(page).toHaveURL(new RegExp(`/budgetchange/edit\\?id=${proposal.id}`));
        if (!bjp) await expect(page.locator('input[name="proposal_type"][type="radio"]:not(:checked)')).toBeDisabled();
        await page.locator('#reason').fill('E2E revision completed');
        await page.locator('#comment').fill('E2E feedback: revision completed as requested');
        const update = page.waitForResponse(r=>r.request().method()==='PUT' && new URL(r.url()).pathname===`/budgetchange/api/${proposal.id}/update`);
        await page.locator(`button[data-status="${direct ? 'WAPPR' : 'SUBMITTED_TO_MANAGER'}"]`).click();
        expect((await update).ok()).toBeTruthy();
        if (!direct) {
          await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
          await openBudgetChangeProposalFromNotification(page, task(proposal.id, /Draft Review Required:/i));
          await submitBudgetChangeApprovalAction(page,'APPROVED');
        }
        await loginBudgetChange(page, actor);
        await assertCurrentApproval(page, proposal.title,{status:'WAPPR', ...(role==='Department General Manager'?{}:{currentApproval:role})});
        await openBudgetChangeProposalFromNotification(page, task(proposal.id,approval));
      }
      await submitBudgetChangeApprovalAction(page,'APPROVED');
      await assertBudgetChangeNotificationReadState(page,task(proposal.id,/(?:Delegated )?Request For Approval:/i),true);
      } finally {
        if (delegationId) {
          await loginBudgetChange(page, actor);
          await expireBudgetChangeDelegation(page, delegationId);
        }
      }
      if (role === delegationRole) {
        await loginBudgetChange(page, actor);
        await assertBudgetChangeNotificationReadState(page,task(proposal.id,approval),true);
        await assertBudgetChangeVisibleInList(page,proposal.title);
        const row = await assertCurrentApproval(page,proposal.title,{status:index===steps.length-1?'APPROVED':'WAPPR'});
        const delegatedStep = role === 'Station Manager' ? 5 : 7;
        expect(row.statuses.find(s=>s.status==='APPROVED' && s.step===delegatedStep)?.is_delegated).toBe(true);
      }
    }
    if (delegationRole === 'President Director') {
      await loginBudgetChange(page, 'finance_staff_leader_bjp');
      await assertBudgetChangeNotification(page, task(proposal.id, /Finance Review Required:/i));
    }
    await loginBudgetChange(page,bjp ? 'finance_staff_leader_bjp' : 'finance_staff_leader_bjs');
    await assertBudgetChangeVisibleInList(page,proposal.title);
    await assertCurrentApproval(page,proposal.title,{status:'APPROVED',nextApproval:''});
    await openBudgetChangeProposalFromNotification(page,task(proposal.id,/Finance Review Required:/i));
    await closeBudgetChangeProposal(page,proposal.title,proposal.id);
    await assertCurrentApproval(page,proposal.title,{status:'CLOSED',nextApproval:''});
  });
}
