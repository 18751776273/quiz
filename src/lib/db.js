export const DB = {
  dbName: "FlashCardDB_V1",
  version: 5,

  open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.version);

      request.onupgradeneeded = (e) => {
        const db = e.target.result;

        if (!db.objectStoreNames.contains("subjects")) {
          db.createObjectStore("subjects", { keyPath: "id" });
        }

        if (!db.objectStoreNames.contains("questions")) {
          const qStore = db.createObjectStore("questions", { keyPath: "id" });
          qStore.createIndex("chapterId", "chapterId", { unique: false });
        }

        if (!db.objectStoreNames.contains("records")) {
          db.createObjectStore("records", { keyPath: "id" });
        }

        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }

        if (!db.objectStoreNames.contains("pendingSync")) {
          db.createObjectStore("pendingSync", { keyPath: "id" });
        }

        if (!db.objectStoreNames.contains("aiExplanations")) {
          db.createObjectStore("aiExplanations", { keyPath: "id" });
        }
      };

      request.onsuccess = (e) => resolve(e.target.result);
      request.onerror = (e) => reject(e.target.error);
    });
  },

  destroyDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(this.dbName);
      request.onsuccess = () => resolve(true);
      request.onblocked = () => resolve(false);
      request.onerror = (e) => reject(e.target.error);
    });
  },

  async clearAllLocalData() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const stores = Array.from(db.objectStoreNames || []);
      const tx = db.transaction(stores, "readwrite");
      stores.forEach((name) => tx.objectStore(name).clear());
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB clearAllLocalData 事务已中止"));
    });
  },

  async getSubjects() {
    const db = await this.open();
    return new Promise((resolve) => {
      const tx = db.transaction("subjects", "readonly");
      tx.objectStore("subjects").getAll().onsuccess = (e) => {
        const list = (e.target.result || []).sort(
          (a, b) => (a.order ?? 999999) - (b.order ?? 999999)
        );
        resolve(list);
      };
    });
  },

  async getQuestions(chapterId) {
    const db = await this.open();
    return new Promise((resolve) => {
      const tx = db.transaction("questions", "readonly");
      const index = tx.objectStore("questions").index("chapterId");
      index.getAll(chapterId).onsuccess = (e) => resolve(e.target.result || []);
    });
  },

  async getMeta(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("meta", "readonly");
      const req = tx.objectStore("meta").get(key);

      req.onsuccess = (e) => resolve(e.target.result?.value);
      req.onerror = (e) => reject(e.target.error);
    });
  },

  async setMeta(key, value) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({
        key,
        value,
        updatedAt: Date.now(),
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB meta 事务已中止"));
    });
  },

  async saveData(subject, questions) {
    const db = await this.open();
    const currentList = await this.getSubjects();
    const existed = currentList.find((item) => item.id === subject.id);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(["subjects", "questions"], "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB 事务已中止"));

      const subjectsStore = tx.objectStore("subjects");
      currentList.forEach((item) => {
        if (
          subject?.subscribeId &&
          item?.subscribeId === subject.subscribeId &&
          item?.id !== subject.id
        ) {
          subjectsStore.delete(item.id);
        }
      });
      subjectsStore.put({
        ...subject,
        order: existed?.order ?? currentList.length,
      });

      const qStore = tx.objectStore("questions");
      questions.forEach((q) => qStore.put(q));
    });
  },

  async updateQuestion(question) {
    if (!question?.id) return false;
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("questions", "readwrite");
      tx.objectStore("questions").put(question);

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB updateQuestion 事务已中止"));
    });
  },

  async saveRecord(record) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      tx.objectStore("records").put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB record 事务已中止"));
    });
  },

  async saveRecords(records) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      const store = tx.objectStore("records");

      (records || []).forEach((record) => {
        if (record?.id) store.put(record);
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB record 批量事务已中止"));
    });
  },

  async replaceAllRecords(records) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      const store = tx.objectStore("records");

      store.clear();
      (records || []).forEach((record) => {
        if (record?.id) store.put(record);
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB replaceAllRecords 事务已中止"));
    });
  },

  async getRecords(questionIds) {
    const db = await this.open();
    return new Promise((resolve) => {
      const tx = db.transaction("records", "readonly");
      const store = tx.objectStore("records");
      const results = {};
      let count = 0;

      if (!questionIds.length) return resolve({});

      questionIds.forEach((qId) => {
        store.get(qId).onsuccess = (e) => {
          if (e.target.result) results[qId] = e.target.result;
          count++;
          if (count === questionIds.length) resolve(results);
        };
      });
    });
  },

  async clearRecords(questionIds) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      const store = tx.objectStore("records");

      questionIds.forEach((id) => store.delete(id));

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB clearRecords 事务已中止"));
    });
  },

  async clearAllRecords() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      tx.objectStore("records").clear();

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB clearAllRecords 事务已中止"));
    });
  },

  async queuePendingChange(change) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pendingSync", "readwrite");
      tx.objectStore("pendingSync").put({
        ...change,
        queuedAt: change?.queuedAt ?? Date.now(),
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB pendingSync 事务已中止"));
    });
  },

  async getPendingChanges() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pendingSync", "readonly");
      const req = tx.objectStore("pendingSync").getAll();

      req.onsuccess = (e) => {
        const list = e.target.result || [];
        list.sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0));
        resolve(list);
      };
      req.onerror = (e) => reject(e.target.error);
    });
  },

  async removePendingChanges(ids) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pendingSync", "readwrite");
      const store = tx.objectStore("pendingSync");

      (ids || []).forEach((id) => store.delete(id));

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB removePendingChanges 事务已中止"));
    });
  },

  async clearPendingChanges() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pendingSync", "readwrite");
      tx.objectStore("pendingSync").clear();

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB clearPendingChanges 事务已中止"));
    });
  },

  async getQuestionIdsBySubject(subject) {
    const allIds = [];
    for (const chap of subject?.chapters || []) {
      const questions = await this.getQuestions(chap.id);
      allIds.push(...questions.map((q) => q.id));
    }
    return allIds;
  },

  async deleteSubject(subject) {
    const db = await this.open();
    const questionIds = await this.getQuestionIdsBySubject(subject);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        ["subjects", "questions", "records", "pendingSync"],
        "readwrite"
      );
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB deleteSubject 事务已中止"));

      tx.objectStore("subjects").delete(subject.id);

      const qStore = tx.objectStore("questions");
      const rStore = tx.objectStore("records");
      const pStore = tx.objectStore("pendingSync");

      questionIds.forEach((id) => {
        qStore.delete(id);
        rStore.delete(id);
        pStore.delete(id);
      });
    });
  },

  async deleteSubjectKeepRecords(subject) {
    const db = await this.open();
    const questionIds = await this.getQuestionIdsBySubject(subject);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(["subjects", "questions"], "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB deleteSubjectKeepRecords 事务已中止"));

      tx.objectStore("subjects").delete(subject.id);

      const qStore = tx.objectStore("questions");
      questionIds.forEach((id) => {
        qStore.delete(id);
      });
    });
  },

  async clearAllSubjectsAndQuestions() {
    const db = await this.open();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(["subjects", "questions"], "readwrite");
      tx.objectStore("subjects").clear();
      tx.objectStore("questions").clear();

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB clearAllSubjectsAndQuestions 事务已中止"));
    });
  },

  async updateSubjectsOrder(subjects) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("subjects", "readwrite");
      const store = tx.objectStore("subjects");

      subjects.forEach((sub, index) => {
        store.put({
          ...sub,
          order: index,
        });
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB updateSubjectsOrder 事务已中止"));
    });
  },

  async getChapterStats(chapters) {
    const db = await this.open();

    return new Promise((resolve, reject) => {
      if (!chapters.length) {
        resolve({});
        return;
      }

      const tx = db.transaction(["questions", "records"], "readonly");
      const rStore = tx.objectStore("records");
      const qStore = tx.objectStore("questions");
      const qIndex = qStore.index("chapterId");

      const stats = {};

      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB getChapterStats 事务已中止"));

      rStore.getAll().onsuccess = (e) => {
        const answeredRecordIds = new Set(
          (e.target.result || [])
            .filter((record) => {
              const selected = String(record?.selected || "").trim();
              return selected.length > 0 || !!record?.isCorrect || !!record?.isPartial;
            })
            .map((record) => record.id)
        );
        let processed = 0;

        chapters.forEach((chap) => {
          qIndex.getAllKeys(chap.id).onsuccess = (evt) => {
            const qIds = evt.target.result || [];
            let doneCount = 0;

            qIds.forEach((id) => {
              if (answeredRecordIds.has(id)) doneCount++;
            });

            stats[chap.id] = doneCount;
            processed++;

            if (processed === chapters.length) {
              resolve(stats);
            }
          };
        });
      };
    });
  },

  async getAiExplanation(id) {
    if (!id) return null;
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("aiExplanations", "readonly");
      const req = tx.objectStore("aiExplanations").get(id);

      req.onsuccess = (e) => resolve(e.target.result?.data || null);
      req.onerror = (e) => reject(e.target.error);
    });
  },

  async saveAiExplanation(id, data) {
    if (!id || !data) return false;
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("aiExplanations", "readwrite");
      tx.objectStore("aiExplanations").put({
        id,
        data,
        updatedAt: Date.now(),
      });

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
      tx.onabort = (e) =>
        reject(e.target.error || new Error("IndexedDB aiExplanations 事务已中止"));
    });
  },
};
