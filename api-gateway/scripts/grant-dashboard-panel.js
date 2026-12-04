// One-off, for the deploy that introduced the `dashboard_panel` permission: the Dashboard tab used to be shown to
// every non-admin, so this gives the new permission to everyone who already exists. Untick it afterwards for those
// who should not have it. Anyone holding `all` already has it.
//
//   node scripts/grant-dashboard-panel.js           # counts what would change, writes nothing
//   node scripts/grant-dashboard-panel.js --apply   # writes
//
// Run it ONCE: running it again later gives the Dashboard back to people it was removed from.
require('dotenv').config();
const mongoose = require('mongoose');
const GlobalUser = require('../src/models/GlobalUser.model');
const CustomRole = require('../src/models/CustomRole.model');
const DomainRule = require('../src/models/DomainRule.model');

const PERMISSION = 'dashboard_panel';
const WITHOUT = { $nin: ['all', PERMISSION] };

const TARGETS = [
    {
        label: 'users (manual permissions)',
        model: GlobalUser,
        // Users on a custom role take their permissions from the role, handled below.
        filter: { custom_role_id: null, brand_memberships: { $elemMatch: { permissions: WITHOUT } } },
        update: { $addToSet: { 'brand_memberships.$[membership].permissions': PERMISSION } },
        options: { arrayFilters: [{ 'membership.permissions': WITHOUT }] },
    },
    {
        label: 'custom roles',
        model: CustomRole,
        filter: { permissions: WITHOUT },
        update: { $addToSet: { permissions: PERMISSION } },
    },
    {
        label: 'domain rules',
        model: DomainRule,
        // An empty list means "all access" when a user is provisioned, so it must stay empty.
        filter: { 'permissions.0': { $exists: true }, permissions: WITHOUT },
        update: { $addToSet: { permissions: PERMISSION } },
    },
];

async function main() {
    const apply = process.argv.includes('--apply');
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/auth_service_db');
    try {
        for (const { label, model, filter, update, options } of TARGETS) {
            if (!apply) {
                console.log(`${label}: ${await model.countDocuments(filter)} would change`);
                continue;
            }
            const result = await model.updateMany(filter, update, options);
            console.log(`${label}: ${result.modifiedCount} changed`);
        }
        if (!apply) console.log('Nothing was written. Run again with --apply to write.');
    } finally {
        await mongoose.disconnect();
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
