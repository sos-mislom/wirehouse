import test from 'node:test';
import assert from 'node:assert/strict';
import {canAccessManagerScreen,canAccessStaffTab,canManageLeaseDocuments} from '../apps/web/src/shared/manager-screen-access.ts';

test('Engineer persona retains operations and chat without exposing finance or administration',()=>{
 const engineer={role:'manager',permissions:['workspace.read','readings.review','meters.write','documents.read','tickets.accept']};
 for(const screen of ['dashboard','tickets','chat','operations','profile'])assert.equal(canAccessManagerScreen(engineer,screen),true,screen);
 for(const screen of ['billing','staff','staff-add','import','ticket-create','property-add','unit-add','tenant-add','lease-add'])assert.equal(canAccessManagerScreen(engineer,screen),false,screen);
});
test('Navigation permissions remain inside role ceilings and cover direct forms and staff tabs',()=>{
 for(const role of ['worker','tenant'])assert.equal(canAccessManagerScreen({role,permissions:['workspace.read','finance.read','users.manage']},'billing'),false);
 const manager={role:'manager'};
 assert.equal(canAccessManagerScreen(manager,'billing'),true);assert.equal(canAccessManagerScreen(manager,'staff'),true);
 assert.equal(canAccessStaffTab(manager,'users'),true);assert.equal(canAccessStaffTab(manager,'access'),false);assert.equal(canAccessStaffTab(manager,'audit'),false);
 const admin={role:'admin',permissions:['workspace.read','audit.read']};
 assert.equal(canAccessManagerScreen(admin,'staff'),true);assert.equal(canAccessStaffTab(admin,'users'),false);assert.equal(canAccessStaffTab(admin,'audit'),true);
 assert.equal(canAccessManagerScreen(admin,'staff-add'),false);
});
test('Lease document actions use documents.write independently from editing the lease',()=>{
 assert.equal(canManageLeaseDocuments({role:'manager',permissions:['workspace.read','documents.write']}),true);
 assert.equal(canManageLeaseDocuments({role:'manager',permissions:['workspace.read','leases.write']}),false);
 assert.equal(canManageLeaseDocuments({role:'admin'}),true);
 for(const role of ['worker','tenant'])assert.equal(canManageLeaseDocuments({role,permissions:['documents.write']}),false);
});
