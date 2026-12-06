/**
 * In-Memory Firestore Emulator for Development and Testing
 * 
 * Provides an in-memory, fully compatible Firestore database interface
 * so OBMS operates seamlessly when Firebase service account credentials
 * are not configured locally.
 * 
 * Supports:
 * - Collections, documents, auto IDs
 * - Querying: where (==, !=, >, >=, <, <=, in, array-contains), orderBy, limit, offset
 * - Document operations: get, set (with merge), update, delete
 * - FieldValue transforms: serverTimestamp, increment, arrayUnion, arrayRemove, delete
 * - Batches: db.batch().set/update/delete().commit()
 * - Transactions: db.runTransaction(async (t) => { ... })
 * - Aggregations: query.count().get()
 * - Pre-seeded demo dataset: blood banks, test users, blood inventory, requests, donations
 */

const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { Timestamp, FieldValue } = require('firebase-admin/firestore');

// Helper to get nested field value supporting dot notation e.g. "address.city"
function getFieldValue(obj, fieldPath) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (!fieldPath.includes('.')) return obj[fieldPath];
  const parts = fieldPath.split('.');
  let current = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

// Helper to set nested field value supporting dot notation
function setFieldValue(obj, fieldPath, value) {
  if (!fieldPath.includes('.')) {
    obj[fieldPath] = value;
    return;
  }
  const parts = fieldPath.split('.');
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!current[part] || typeof current[part] !== 'object') {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
}

// Deep clone data while preserving Timestamp and Date objects
function cloneData(data) {
  if (data === null || data === undefined) return data;
  if (data instanceof Timestamp) {
    return Timestamp.fromMillis(data.toMillis());
  }
  if (data instanceof Date) {
    return new Date(data.getTime());
  }
  if (Array.isArray(data)) {
    return data.map(cloneData);
  }
  if (typeof data === 'object') {
    const copy = {};
    for (const key of Object.keys(data)) {
      copy[key] = cloneData(data[key]);
    }
    return copy;
  }
  return data;
}

// Apply FieldValue transforms
function applyTransforms(targetVal, transformVal) {
  if (transformVal && transformVal.constructor) {
    const name = transformVal.constructor.name;
    if (name === 'ServerTimestampTransform') {
      return Timestamp.now();
    }
    if (name === 'NumericIncrementTransform') {
      const operand = transformVal.operand !== undefined ? transformVal.operand : 0;
      return (Number(targetVal) || 0) + Number(operand);
    }
    if (name === 'ArrayUnionTransform') {
      const base = Array.isArray(targetVal) ? [...targetVal] : [];
      const elements = transformVal.elements || [];
      for (const el of elements) {
        if (!base.some(item => JSON.stringify(item) === JSON.stringify(el))) {
          base.push(el);
        }
      }
      return base;
    }
    if (name === 'ArrayRemoveTransform') {
      const base = Array.isArray(targetVal) ? [...targetVal] : [];
      const elements = transformVal.elements || [];
      return base.filter(item => !elements.some(el => JSON.stringify(el) === JSON.stringify(item)));
    }
    if (name === 'DeleteTransform') {
      return undefined;
    }
  }
  return transformVal;
}

// Compare two values for query filtering and ordering
function compareValues(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;

  if (a instanceof Timestamp && b instanceof Timestamp) {
    return a.toMillis() - b.toMillis();
  }
  if (a instanceof Timestamp && b instanceof Date) {
    return a.toMillis() - b.getTime();
  }
  if (a instanceof Date && b instanceof Timestamp) {
    return a.getTime() - b.toMillis();
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }

  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a.localeCompare(b);
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b ? 0 : a ? 1 : -1;
  }
  return String(a).localeCompare(String(b));
}

class MockDocumentSnapshot {
  constructor(id, data, ref) {
    this.id = id;
    this._data = data ? cloneData(data) : null;
    this.ref = ref;
  }

  get exists() {
    return this._data !== null;
  }

  data() {
    return this._data ? cloneData(this._data) : undefined;
  }

  get(fieldPath) {
    if (!this._data) return undefined;
    return getFieldValue(this._data, fieldPath);
  }
}

class MockQuerySnapshot {
  constructor(docs) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }

  forEach(callback) {
    this.docs.forEach(callback);
  }
}

class MockDocumentReference {
  constructor(db, collectionName, id) {
    this._db = db;
    this.collectionName = collectionName;
    this.id = id;
    this.path = `${collectionName}/${id}`;
  }

  async get() {
    const rawData = this._db._getDocData(this.collectionName, this.id);
    return new MockDocumentSnapshot(this.id, rawData, this);
  }

  async set(data, options = {}) {
    this._db._setDocData(this.collectionName, this.id, data, options);
    return { writeTime: Timestamp.now() };
  }

  async update(data) {
    const exists = this._db._hasDoc(this.collectionName, this.id);
    if (!exists) {
      const err = new Error(`Document not found for update: ${this.path}`);
      err.code = 5; // NOT_FOUND
      throw err;
    }
    this._db._updateDocData(this.collectionName, this.id, data);
    return { writeTime: Timestamp.now() };
  }

  async delete() {
    this._db._deleteDoc(this.collectionName, this.id);
    return { writeTime: Timestamp.now() };
  }
}

class MockQuery {
  constructor(db, collectionName, filters = [], orderBys = [], limitCount = null, offsetCount = null) {
    this._db = db;
    this.collectionName = collectionName;
    this._filters = [...filters];
    this._orderBys = [...orderBys];
    this._limitCount = limitCount;
    this._offsetCount = offsetCount;
  }

  where(field, op, val) {
    return new MockQuery(
      this._db,
      this.collectionName,
      [...this._filters, { field, op, val }],
      this._orderBys,
      this._limitCount,
      this._offsetCount
    );
  }

  orderBy(field, dir = 'asc') {
    return new MockQuery(
      this._db,
      this.collectionName,
      this._filters,
      [...this._orderBys, { field, dir: dir.toLowerCase() }],
      this._limitCount,
      this._offsetCount
    );
  }

  limit(n) {
    return new MockQuery(
      this._db,
      this.collectionName,
      this._filters,
      this._orderBys,
      Number(n),
      this._offsetCount
    );
  }

  offset(n) {
    return new MockQuery(
      this._db,
      this.collectionName,
      this._filters,
      this._orderBys,
      this._limitCount,
      Number(n)
    );
  }

  count() {
    return {
      get: async () => {
        const snap = await this.get();
        return {
          data: () => ({ count: snap.size })
        };
      }
    };
  }

  async get() {
    const collectionDocs = this._db._getAllDocs(this.collectionName);
    let matched = [];

    for (const [docId, docData] of collectionDocs.entries()) {
      let isMatch = true;
      for (const filter of this._filters) {
        const docVal = getFieldValue(docData, filter.field);
        const filterVal = filter.val;

        switch (filter.op) {
          case '==':
            if (compareValues(docVal, filterVal) !== 0) isMatch = false;
            break;
          case '!=':
            if (compareValues(docVal, filterVal) === 0) isMatch = false;
            break;
          case '>':
            if (compareValues(docVal, filterVal) <= 0) isMatch = false;
            break;
          case '>=':
            if (compareValues(docVal, filterVal) < 0) isMatch = false;
            break;
          case '<':
            if (compareValues(docVal, filterVal) >= 0) isMatch = false;
            break;
          case '<=':
            if (compareValues(docVal, filterVal) > 0) isMatch = false;
            break;
          case 'in':
            if (!Array.isArray(filterVal) || !filterVal.some(v => compareValues(docVal, v) === 0)) {
              isMatch = false;
            }
            break;
          case 'array-contains':
            if (!Array.isArray(docVal) || !docVal.some(item => compareValues(item, filterVal) === 0)) {
              isMatch = false;
            }
            break;
          default:
            if (docVal !== filterVal) isMatch = false;
        }

        if (!isMatch) break;
      }

      if (isMatch) {
        matched.push({ id: docId, data: docData });
      }
    }

    // Apply sorting
    if (this._orderBys.length > 0) {
      matched.sort((a, b) => {
        for (const ord of this._orderBys) {
          const valA = getFieldValue(a.data, ord.field);
          const valB = getFieldValue(b.data, ord.field);
          const cmp = compareValues(valA, valB);
          if (cmp !== 0) {
            return ord.dir === 'desc' ? -cmp : cmp;
          }
        }
        return 0;
      });
    }

    // Apply offset
    if (typeof this._offsetCount === 'number' && this._offsetCount > 0) {
      matched = matched.slice(this._offsetCount);
    }

    // Apply limit
    if (typeof this._limitCount === 'number' && this._limitCount >= 0) {
      matched = matched.slice(0, this._limitCount);
    }

    const docSnapshots = matched.map(
      item => new MockDocumentSnapshot(item.id, item.data, new MockDocumentReference(this._db, this.collectionName, item.id))
    );

    return new MockQuerySnapshot(docSnapshots);
  }
}

class MockCollectionReference extends MockQuery {
  constructor(db, collectionName) {
    super(db, collectionName);
    this.id = collectionName;
  }

  doc(id) {
    const docId = id ? String(id) : ('doc_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16));
    return new MockDocumentReference(this._db, this.collectionName, docId);
  }

  async add(data) {
    const newDoc = this.doc();
    await newDoc.set(data);
    return newDoc;
  }
}

class MockWriteBatch {
  constructor(db) {
    this._db = db;
    this._ops = [];
  }

  set(docRef, data, options = {}) {
    this._ops.push({ type: 'set', docRef, data, options });
    return this;
  }

  update(docRef, data) {
    this._ops.push({ type: 'update', docRef, data });
    return this;
  }

  delete(docRef) {
    this._ops.push({ type: 'delete', docRef });
    return this;
  }

  async commit() {
    for (const op of this._ops) {
      if (op.type === 'set') {
        await op.docRef.set(op.data, op.options);
      } else if (op.type === 'update') {
        await op.docRef.update(op.data);
      } else if (op.type === 'delete') {
        await op.docRef.delete();
      }
    }
    this._ops = [];
    return { writeTime: Timestamp.now() };
  }
}

class MockTransaction {
  constructor(db) {
    this._db = db;
    this._ops = [];
  }

  async get(docRef) {
    return await docRef.get();
  }

  set(docRef, data, options = {}) {
    this._ops.push({ type: 'set', docRef, data, options });
    return this;
  }

  update(docRef, data) {
    const exists = this._db._hasDoc(docRef.collectionName, docRef.id);
    if (!exists) {
      const err = new Error(`Document not found for update: ${docRef.path}`);
      err.code = 5;
      throw err;
    }
    this._ops.push({ type: 'update', docRef, data });
    return this;
  }

  delete(docRef) {
    this._ops.push({ type: 'delete', docRef });
    return this;
  }

  _commit() {
    for (const op of this._ops) {
      if (op.type === 'set') {
        this._db._setDocData(op.docRef.collectionName, op.docRef.id, op.data, op.options);
      } else if (op.type === 'update') {
        this._db._updateDocData(op.docRef.collectionName, op.docRef.id, op.data);
      } else if (op.type === 'delete') {
        this._db._deleteDoc(op.docRef.collectionName, op.docRef.id);
      }
    }
    this._ops = [];
  }
}

class MockFirestore {
  constructor() {
    this._collections = new Map();
    this._seedInitialData();
  }

  settings() {}

  collection(name) {
    return new MockCollectionReference(this, name);
  }

  batch() {
    return new MockWriteBatch(this);
  }

  async runTransaction(updateFunction) {
    if (!this._txQueue) {
      this._txQueue = Promise.resolve();
    }
    const execTx = async () => {
      const transaction = new MockTransaction(this);
      const result = await updateFunction(transaction);
      transaction._commit();
      return result;
    };
    const next = this._txQueue.then(execTx, execTx);
    this._txQueue = next.catch(() => {});
    return next;
  }

  _getCollectionMap(name) {
    if (!this._collections.has(name)) {
      this._collections.set(name, new Map());
    }
    return this._collections.get(name);
  }

  _hasDoc(collectionName, docId) {
    const col = this._getCollectionMap(collectionName);
    return col.has(String(docId));
  }

  _getDocData(collectionName, docId) {
    const col = this._getCollectionMap(collectionName);
    return col.get(String(docId)) || null;
  }

  _getAllDocs(collectionName) {
    return this._getCollectionMap(collectionName);
  }

  _setDocData(collectionName, docId, data, options = {}) {
    const col = this._getCollectionMap(collectionName);
    const id = String(docId);
    let target = {};

    if (options && options.merge && col.has(id)) {
      target = cloneData(col.get(id));
    }

    // Process fields
    for (const [key, val] of Object.entries(data)) {
      const transformed = applyTransforms(getFieldValue(target, key), val);
      if (transformed === undefined) {
        delete target[key];
      } else {
        setFieldValue(target, key, cloneData(transformed));
      }
    }

    col.set(id, target);
  }

  _updateDocData(collectionName, docId, data) {
    const col = this._getCollectionMap(collectionName);
    const id = String(docId);
    const target = cloneData(col.get(id) || {});

    for (const [key, val] of Object.entries(data)) {
      const currentVal = getFieldValue(target, key);
      const transformed = applyTransforms(currentVal, val);
      if (transformed === undefined) {
        delete target[key];
      } else {
        setFieldValue(target, key, cloneData(transformed));
      }
    }

    col.set(id, target);
  }

  _deleteDoc(collectionName, docId) {
    const col = this._getCollectionMap(collectionName);
    col.delete(String(docId));
  }

  _seedInitialData() {
    const now = Timestamp.now();
    const standardHash = bcrypt.hashSync('TestPass@123', 10);

    // 1. Seed Blood Banks
    const bloodBanksCol = this._getCollectionMap('bloodBanks');
    const banks = [
      {
        bankId: 'bank-1',
        name: 'City Central Blood Centre',
        address: { street: '100 Healthcare Parkway', city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        city: 'Mumbai',
        state: 'Maharashtra',
        contactNumber: '+91 22 0000 1111',
        email: 'info@citycentralblood.org',
        operatingStatus: 'OPEN',
        operatingHours: { weekdays: '24 Hours', weekends: '24 Hours' },
        isVerified: true,
        isActive: true,
        createdAt: now,
        updatedAt: now
      },
      {
        bankId: 'bank-2',
        name: 'Regional Red Cross Blood Centre',
        address: { street: '50 Red Cross Marg', city: 'Delhi', state: 'Delhi', pincode: '110001' },
        city: 'Delhi',
        state: 'Delhi',
        contactNumber: '+91 11 0000 2222',
        email: 'contact@regionalredcross.org',
        operatingStatus: 'OPEN',
        operatingHours: { weekdays: '08:00 - 20:00', weekends: '08:00 - 14:00' },
        isVerified: true,
        isActive: true,
        createdAt: now,
        updatedAt: now
      },
      {
        bankId: 'bank-3',
        name: 'Apollo Lifeline Blood Centre',
        address: { street: '88 Bannerghatta Main Rd', city: 'Bangalore', state: 'Karnataka', pincode: '560076' },
        city: 'Bangalore',
        state: 'Karnataka',
        contactNumber: '+91 80 4030 4000',
        email: 'apollo.blood@lifeline.org',
        operatingStatus: 'OPEN',
        operatingHours: { weekdays: '24 Hours', weekends: '24 Hours' },
        isVerified: true,
        isActive: true,
        createdAt: now,
        updatedAt: now
      }
    ];
    banks.forEach(b => bloodBanksCol.set(b.bankId, b));

    // 2. Seed Default Test Users
    const usersCol = this._getCollectionMap('users');
    const donorsCol = this._getCollectionMap('donors');

    const defaultUsers = [
      {
        userId: 'usr_admin_1',
        name: 'System Administrator',
        email: 'admin@obms.org',
        phone: '+91 98765 00001',
        role: 'ADMIN',
        dateOfBirth: Timestamp.fromDate(new Date('1985-05-15')),
        gender: 'OTHER',
        address: { street: '1 Admin Tower', city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        isActive: true,
        isVerified: true,
        tokenVersion: 0,
        passwordHash: standardHash,
        createdAt: now,
        updatedAt: now
      },
      {
        userId: 'usr_donor_1',
        name: 'Rahul Sharma',
        email: 'donor@obms.org',
        phone: '+91 98765 43210',
        role: 'DONOR',
        dateOfBirth: Timestamp.fromDate(new Date('1994-08-20')),
        gender: 'MALE',
        address: { street: '12 Green Park', city: 'Mumbai', state: 'Maharashtra', pincode: '400050' },
        isActive: true,
        isVerified: true,
        tokenVersion: 0,
        passwordHash: standardHash,
        createdAt: now,
        updatedAt: now
      },
      {
        userId: 'usr_recip_1',
        name: 'Priya Patel',
        email: 'recipient@obms.org',
        phone: '+91 98765 12345',
        role: 'RECIPIENT',
        dateOfBirth: Timestamp.fromDate(new Date('1996-11-10')),
        gender: 'FEMALE',
        address: { street: '45 Sunset Boulevard', city: 'Mumbai', state: 'Maharashtra', pincode: '400052' },
        isActive: true,
        isVerified: true,
        tokenVersion: 0,
        passwordHash: standardHash,
        createdAt: now,
        updatedAt: now
      }
    ];

    defaultUsers.forEach(u => usersCol.set(u.userId, u));

    // Seed donor profile for usr_donor_1
    donorsCol.set('usr_donor_1', {
      donorId: 'usr_donor_1',
      userId: 'usr_donor_1',
      bloodGroup: 'O+',
      weightKg: 72,
      isEligible: true,
      medicalNotes: 'Voluntary recurring donor',
      lastDonationDate: null,
      totalDonations: 2,
      preferredBloodBankId: 'bank-1',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });

    // 3. Seed Blood Inventory (schema-aligned componentType values)
    const inventoryCol = this._getCollectionMap('bloodInventory');
    const sampleInventory = [
      { id: 'inv-1', group: 'O+', comp: 'Whole Blood', qty: 25, bankId: 'bank-1', expDays: 30 },
      { id: 'inv-2', group: 'O-', comp: 'Red Blood Cells', qty: 10, bankId: 'bank-1', expDays: 25 },
      { id: 'inv-3', group: 'A+', comp: 'Whole Blood', qty: 18, bankId: 'bank-1', expDays: 28 },
      { id: 'inv-4', group: 'A-', comp: 'Platelets', qty: 8, bankId: 'bank-2', expDays: 5 },
      { id: 'inv-5', group: 'B+', comp: 'Whole Blood', qty: 22, bankId: 'bank-1', expDays: 32 },
      { id: 'inv-6', group: 'B-', comp: 'Plasma', qty: 14, bankId: 'bank-2', expDays: 180 },
      { id: 'inv-7', group: 'AB+', comp: 'Whole Blood', qty: 9, bankId: 'bank-3', expDays: 20 },
      { id: 'inv-8', group: 'AB-', comp: 'Whole Blood', qty: 5, bankId: 'bank-3', expDays: 15 }
    ];

    for (const item of sampleInventory) {
      const expDate = new Date();
      expDate.setDate(expDate.getDate() + item.expDays);
      inventoryCol.set(item.id, {
        inventoryId: item.id,
        bloodBankId: item.bankId,
        bloodGroup: item.group,
        componentType: item.comp,
        quantity: item.qty,
        status: 'AVAILABLE',
        screeningStatus: 'CLEARED',
        collectedDate: now,
        expiryDate: Timestamp.fromDate(expDate),
        createdAt: now,
        updatedAt: now
      });
    }

    // 4. Seed Blood Requests
    const requestsCol = this._getCollectionMap('bloodRequests');
    requestsCol.set('req-101', {
      requestId: 'req-101',
      requesterId: 'usr_recip_1',
      bloodBankId: 'bank-1',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      requiredQuantity: 2,
      urgency: 'HIGH',
      requestStatus: 'PENDING',
      requestReason: 'Scheduled surgery support',
      hospital: 'Metro Heart Institute',
      location: 'Mumbai',
      fulfilledByInventoryIds: [],
      requestedAt: now,
      approvedAt: null,
      fulfilledAt: null,
      createdAt: now,
      updatedAt: now
    });

    // 5. Seed Donations (schema-aligned fields)
    const donationsCol = this._getCollectionMap('donations');
    donationsCol.set('don-201', {
      donationId: 'don-201',
      donorId: 'usr_donor_1',
      bloodBankId: 'bank-1',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      quantity: 1,
      donationDate: now,
      donationStatus: 'COMPLETED',
      appointmentId: null,
      screeningNotes: 'Routine voluntary donation',
      createdAt: now,
      updatedAt: now
    });
  }
}

function createMockFirestore() {
  return new MockFirestore();
}

module.exports = {
  createMockFirestore,
  MockFirestore
};
