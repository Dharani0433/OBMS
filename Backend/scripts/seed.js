const dotenv = require('dotenv');

dotenv.config();

const { admin, db, auth } = require('../src/config/firebase');

/**
 * Idempotent Seed Script for OBMS Cloud Firestore
 *
 * Rules:
 * 1. Strict adherence to Database/firestore-schema.md.
 * 2. Real Firebase Authentication UID used as document ID for users/{uid} and donors/{uid}.
 * 3. Never store passwords or password hashes in Cloud Firestore.
 * 4. Never overwrite existing documents.
 * 5. Uses generic non-personal test data only.
 * 6. Explicitly executable only; never executed automatically.
 */
async function seedDatabase() {
  console.log('====================================================');
  console.log(' Starting OBMS Firestore Idempotent Seed Script...');
  console.log(` Target Project: ${process.env.FIREBASE_PROJECT_ID || 'obms-d42fd'}`);
  console.log('====================================================');

  const now = admin.firestore.Timestamp.now();

  try {
    // -------------------------------------------------------------------------
    // 1. Blood Banks Collection (Idempotent seed)
    // -------------------------------------------------------------------------
    console.log('\n[1/3] Checking Blood Banks collection...');
    const bloodBanksRef = db.collection('bloodBanks');
    const existingBanks = await bloodBanksRef.limit(1).get();

    let primaryBankId = null;

    if (existingBanks.empty) {
      const b1 = bloodBanksRef.doc();
      primaryBankId = b1.id;
      await b1.set({
        bankId: primaryBankId,
        name: 'City Central Blood Centre',
        address: {
          street: '100 Healthcare Parkway',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001'
        },
        city: 'Mumbai',
        state: 'Maharashtra',
        contactNumber: '+91 22 0000 1111',
        email: 'info@citycentralblood.org',
        operatingStatus: 'OPEN',
        operatingHours: {
          weekdays: '24 Hours',
          weekends: '24 Hours'
        },
        isActive: true,
        createdAt: now,
        updatedAt: now
      });

      const b2 = bloodBanksRef.doc();
      await b2.set({
        bankId: b2.id,
        name: 'Regional Red Cross Blood Centre',
        address: {
          street: '50 Red Cross Marg',
          city: 'Delhi',
          state: 'Delhi',
          pincode: '110001'
        },
        city: 'Delhi',
        state: 'Delhi',
        contactNumber: '+91 11 0000 2222',
        email: 'contact@regionalredcross.org',
        operatingStatus: 'OPEN',
        operatingHours: {
          weekdays: '08:00 - 20:00',
          weekends: '08:00 - 14:00'
        },
        isActive: true,
        createdAt: now,
        updatedAt: now
      });

      console.log('  -> Seeded 2 blood banks.');
    } else {
      console.log('  -> Blood banks collection already contains documents. Skipping to prevent duplicates.');
      primaryBankId = existingBanks.docs[0].id;
    }

    // -------------------------------------------------------------------------
    // 2. Blood Inventory Collection (Idempotent seed)
    // -------------------------------------------------------------------------
    console.log('\n[2/3] Checking Blood Inventory collection...');
    const inventoryRef = db.collection('bloodInventory');
    const existingInv = await inventoryRef.limit(1).get();

    if (existingInv.empty && primaryBankId) {
      const sampleInventory = [
        { group: 'O+', comp: 'Whole Blood', qty: 25, expDays: 35 },
        { group: 'O-', comp: 'Red Blood Cells', qty: 10, expDays: 28 },
        { group: 'A+', comp: 'Whole Blood', qty: 18, expDays: 30 },
        { group: 'A-', comp: 'Platelets', qty: 6, expDays: 4 },
        { group: 'B+', comp: 'Whole Blood', qty: 20, expDays: 35 },
        { group: 'B-', comp: 'Plasma', qty: 12, expDays: 300 },
        { group: 'AB+', comp: 'Whole Blood', qty: 8, expDays: 25 },
        { group: 'AB-', comp: 'Whole Blood', qty: 4, expDays: 20 }
      ];

      for (const item of sampleInventory) {
        const docRef = inventoryRef.doc();
        const expDate = new Date();
        expDate.setDate(expDate.getDate() + item.expDays);

        await docRef.set({
          inventoryId: docRef.id,
          bloodBankId: primaryBankId,
          bloodGroup: item.group,
          componentType: item.comp,
          quantity: item.qty,
          donationId: null,
          collectedDate: now,
          expiryDate: admin.firestore.Timestamp.fromDate(expDate),
          status: 'AVAILABLE',
          createdAt: now,
          updatedAt: now
        });
      }
      console.log(`  -> Seeded ${sampleInventory.length} sample blood inventory records.`);
    } else {
      console.log('  -> Blood inventory already contains documents or no bank available. Skipping.');
    }

    // -------------------------------------------------------------------------
    // 3. Optional Test Users via Firebase Authentication
    // (Only runs if Firebase Admin Auth is configured; never uses fake document IDs)
    // -------------------------------------------------------------------------
    console.log('\n[3/3] Checking Test Users...');

    if (auth && typeof auth.createUser === 'function' && process.env.FIREBASE_CLIENT_EMAIL) {
      const usersRef = db.collection('users');
      const donorsRef = db.collection('donors');

      const testUsers = [
        {
          email: 'admin.test@obms.local',
          password: 'TestPassword@123',
          displayName: 'Test Admin',
          role: 'ADMIN',
          gender: 'OTHER',
          dateOfBirth: '1985-01-01',
          address: { street: '1 Admin Way', city: 'Mumbai', state: 'Maharashtra', pincode: '400001' }
        },
        {
          email: 'donor.test@obms.local',
          password: 'TestPassword@123',
          displayName: 'Test Donor',
          role: 'DONOR',
          bloodGroup: 'O+',
          gender: 'MALE',
          dateOfBirth: '1995-01-01',
          address: { street: '2 Donor Avenue', city: 'Mumbai', state: 'Maharashtra', pincode: '400001' }
        }
      ];

      for (const u of testUsers) {
        let authUid = null;

        // Check if user already exists in Firebase Authentication
        try {
          const existingUserRecord = await auth.getUserByEmail(u.email);
          authUid = existingUserRecord.uid;
          console.log(`  -> User ${u.email} already exists in Firebase Auth (UID: ${authUid}).`);
        } catch (authErr) {
          if (authErr.code === 'auth/user-not-found') {
            // Create user in Firebase Authentication
            const newUserRecord = await auth.createUser({
              email: u.email,
              password: u.password,
              displayName: u.displayName
            });
            authUid = newUserRecord.uid;
            await auth.setCustomUserClaims(authUid, { role: u.role }).catch(() => {});
            console.log(`  -> Created Firebase Auth user: ${u.email} (UID: ${authUid})`);
          } else {
            console.warn(`  -> Could not verify Firebase Auth user ${u.email}: ${authErr.message}`);
          }
        }

        // If valid Auth UID obtained, ensure Firestore users document exists (Document ID = Auth UID)
        if (authUid) {
          const userDocRef = usersRef.doc(authUid);
          const userDoc = await userDocRef.get();

          if (!userDoc.exists) {
            await userDocRef.set({
              userId: authUid,
              name: u.displayName,
              email: u.email,
              phone: '+910000000000',
              role: u.role,
              dateOfBirth: admin.firestore.Timestamp.fromDate(new Date(u.dateOfBirth)),
              gender: u.gender,
              address: u.address,
              profileImageUrl: null,
              isActive: true,
              isVerified: true,
              createdAt: now,
              updatedAt: now
            });
            console.log(`  -> Created Firestore document users/${authUid}`);
          }

          // If DONOR, ensure donors/{authUid} exists
          if (u.role === 'DONOR') {
            const donorDocRef = donorsRef.doc(authUid);
            const donorDoc = await donorDocRef.get();

            if (!donorDoc.exists) {
              await donorDocRef.set({
                donorId: authUid,
                userId: authUid,
                bloodGroup: u.bloodGroup,
                weightKg: 70,
                isEligible: true,
                medicalNotes: 'Sample test donor profile',
                lastDonationDate: null,
                totalDonations: 0,
                preferredBloodBankId: primaryBankId || null,
                isActive: true,
                createdAt: now,
                updatedAt: now
              });
              console.log(`  -> Created Firestore document donors/${authUid}`);
            }
          }
        }
      }
    } else {
      console.log('  -> Firebase Admin Auth credentials not configured in environment. Skipping user creation to prevent fake document IDs.');
    }

    console.log('\n====================================================');
    console.log(' OBMS Firestore Seed completed successfully.');
    console.log('====================================================');
    process.exit(0);
  } catch (error) {
    console.error('\nSeed failed with error:', error.message);
    process.exit(1);
  }
}

// Module export for controlled execution; not run automatically on require/import
if (require.main === module) {
  seedDatabase();
}

module.exports = {
  seedDatabase
};
