import { type CatalogModifierGroup, MAX_MODIFIERS, type ModifierGroupValues } from '@pos/core';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  Icon,
  Notice,
  SelectField,
  Switch,
  TextField,
  useLeaveGuard,
} from '../platform/index.ts';
import styles from './catalog.module.css';
import { ConflictDialog } from './conflict-dialog.tsx';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import {
  checkGroup,
  defaultIdOf,
  filledModifiers,
  type GroupErrors,
  groupConflicts,
  groupDraftOf,
  groupValuesOf,
  type ModifierDraft,
  mergeGroups,
  newGroupDraft,
  newModifier,
} from './modifier-draft.ts';
import { saveModifierGroup } from './save.ts';
import { useTask } from './use-task.ts';

type ModifierGroupEditorProps = {
  /** `null` คือกลุ่มใหม่ */
  group: CatalogModifierGroup | null;
  /** จำนวนเมนูที่ใช้กลุ่มนี้ */
  usedBy: number;
  offline: boolean;
  /** มาจากข้อมูลในเครื่อง ดูได้อย่างเดียว */
  stale: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onSaved: (group: CatalogModifierGroup) => void;
  /** ไม่ใส่คือเลิกใช้กลุ่มจากหน้านี้ไม่ได้ */
  onArchived?: (group: CatalogModifierGroup) => void;
  reload: () => Promise<void>;
  onClose: () => void;
};

const NO_ERRORS: GroupErrors = { names: {}, prices: {} };

/** หน้าต่างแก้กลุ่ม เปิดจากหน้ารายการหรือหน้าสินค้าก็ได้ ค่าที่กรอกในหน้าสินค้าจึงไม่หาย */
export function ModifierGroupEditor(props: ModifierGroupEditorProps) {
  const { usedBy, offline, stale, client, reload, onArchived, onClose } = props;
  const [base, setBase] = useState(props.group);
  const [saved, setSaved] = useState(() =>
    props.group ? groupDraftOf(props.group) : newGroupDraft(),
  );
  const [draft, setDraft] = useState(saved);
  const [errors, setErrors] = useState(NO_ERRORS);
  const [conflict, setConflict] = useState<{
    mine: ModifierGroupValues;
    latest: CatalogModifierGroup;
  } | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [newId] = useState(() => crypto.randomUUID());
  const unconfirmed = useRef<ModifierGroupValues[]>([]);
  const { busy, error, setError, run } = useTask(props.messageOf);

  // เปิดมาตอนไม่มีเน็ตดูได้อย่างเดียว แต่ถ้าเน็ตหลุดระหว่างกรอกยังพิมพ์ต่อได้
  const [openedOffline] = useState(offline);
  const readOnly = stale || (offline && openedOffline);
  const locked = readOnly || busy;
  const canSave = !offline && !stale && !busy;

  const unsaved = JSON.stringify(draft) !== JSON.stringify(saved);
  const { leave, onLeaveStateChange, leaveDialog } = useLeaveGuard();
  const leaveState = busy ? 'saving' : unsaved ? 'edited' : 'clean';
  useEffect(() => onLeaveStateChange(leaveState), [leaveState, onLeaveStateChange]);
  // ผลที่มาถึงหลังปิดหน้าต่างไปแล้วต้องไม่ปิดหน้าต่างที่เปิดใหม่
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  // การผูกกับเมนูอื่นอาจเปลี่ยนหลังโหลดรายการ จำนวนเมนูบนจอจึงต้องโหลดใหม่ตอนเปิด
  useEffect(() => {
    reload();
  }, [reload]);

  const set = (change: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...change }));
  const setModifier = (id: string, change: Partial<ModifierDraft>) =>
    set({
      modifiers: draft.modifiers.map((item) => (item.id === id ? { ...item, ...change } : item)),
    });

  const rebase = (latest: CatalogModifierGroup, values: ModifierGroupValues) => {
    unconfirmed.current = [];
    setBase(latest);
    setSaved(groupDraftOf(latest));
    setDraft(groupDraftOf(values));
    setErrors(NO_ERRORS);
    setConflict(null);
  };

  const save = () => {
    const { values, errors: found } = checkGroup(draft);
    setErrors(found ?? NO_ERRORS);
    if (!values) {
      setError(found.modifiers ?? 'ยังบันทึกไม่ได้ กรุณาแก้ช่องที่มีข้อความสีแดง');
      return;
    }
    run(async () => {
      try {
        const result = await saveModifierGroup(client, {
          id: base?.id ?? newId,
          base,
          values,
          unconfirmed: unconfirmed.current,
        });
        if (!isOpen.current) await reload();
        else if (result.status === 'saved') props.onSaved(result.saved);
        else setConflict({ mine: values, latest: result.saved });
      } catch (caught) {
        const code = codeOf(caught);
        if (code === 'offline') unconfirmed.current.push(values);
        if (code === 'modifier_group_not_found') await reload();
        throw caught;
      }
    });
  };

  const archive = (group: CatalogModifierGroup) =>
    run(async () => {
      try {
        await client.archiveModifierGroup(group, usedBy);
      } catch (caught) {
        const code = codeOf(caught);
        // เลิกใช้ไปแล้ว อาจเป็นคำสั่งก่อนหน้าที่คำตอบไม่กลับมา
        if (code !== 'modifier_group_not_found') {
          if (code === 'modifier_group_uses_changed') await reload();
          if (code !== 'modifier_group_changed') throw caught;
          const latest = await client.modifierGroup(group.id);
          await reload();
          rebase(latest, groupValuesOf(latest));
          setArchiving(false);
          setError('มีคนแก้กลุ่มนี้ก่อนคุณ ค่าในหน้านี้เป็นค่าล่าสุดแล้ว ตรวจแล้วกดเลิกใช้อีกครั้ง');
          return;
        }
      }
      // การผูกกับสินค้าเปลี่ยนด้วย จึงโหลดใหม่ทั้งชุด
      await reload();
      if (isOpen.current) onArchived?.(group);
    });

  const moveUp = (index: number) => {
    const modifiers = [...draft.modifiers];
    const [moved] = modifiers.splice(index, 1);
    if (moved) modifiers.splice(index - 1, 0, moved);
    set({ modifiers });
  };

  const filled = filledModifiers(draft);
  return (
    <>
      <Dialog title={base ? `แก้กลุ่ม ${base.name}` : 'สร้างกลุ่มตัวเลือก'} onClose={() => leave(onClose)}>
        {base && usedBy > 0 && <p>ใช้กับ {usedBy} เมนู การแก้ที่นี่มีผลกับทุกเมนูที่ใช้กลุ่มนี้</p>}
        {offline && (
          <Notice icon="cloud">
            {readOnly ? 'ตอนนี้ไม่มีเน็ต ดูได้แต่ยังแก้ไม่ได้' : 'เน็ตหลุด ค่าที่กรอกไว้ยังอยู่ กดบันทึกได้เมื่อเน็ตกลับมา'}
          </Notice>
        )}
        <form
          className={styles.form}
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (canSave) save();
          }}
        >
          <TextField
            label="ชื่อกลุ่ม"
            placeholder="เช่น ขนาด"
            autoComplete="off"
            disabled={locked}
            value={draft.name}
            error={errors.name}
            onChange={(event) => set({ name: event.target.value })}
          />
          <Switch
            label="ต้องเลือก"
            hint="เช่น ขนาดแก้ว ส่วนท็อปปิงให้ปิดไว้"
            disabled={locked}
            checked={draft.required}
            onChange={(required) => set({ required })}
          />
          <Switch
            label="เลือกได้หลายอย่าง"
            disabled={locked}
            checked={draft.maxSelect > 1}
            onChange={(many) => set({ maxSelect: many ? MAX_MODIFIERS : 1 })}
          />
          <ul className={styles.modifiers}>
            {draft.modifiers.map((item, index) => {
              const name = item.name.trim() || `ตัวเลือกที่ ${index + 1}`;
              return (
                <li key={item.id}>
                  <div className={styles.modifier}>
                    <TextField
                      label={`ตัวเลือกที่ ${index + 1}`}
                      autoComplete="off"
                      disabled={locked}
                      value={item.name}
                      error={errors.names[item.id]}
                      onChange={(event) => setModifier(item.id, { name: event.target.value })}
                    />
                    <TextField
                      label="บวกเพิ่ม"
                      placeholder="0"
                      inputMode="decimal"
                      autoComplete="off"
                      suffix="บาท"
                      disabled={locked}
                      value={item.price}
                      error={errors.prices[item.id]}
                      onChange={(event) => setModifier(item.id, { price: event.target.value })}
                    />
                  </div>
                  <div className={styles.actions}>
                    <Button
                      size="small"
                      disabled={locked}
                      aria-pressed={!item.isAvailable}
                      aria-label={`หมด ${name}`}
                      onClick={() => setModifier(item.id, { isAvailable: !item.isAvailable })}
                    >
                      หมด
                    </Button>
                    <Button
                      size="small"
                      disabled={locked || index === 0}
                      aria-label={`เลื่อนขึ้น ${name}`}
                      onClick={() => moveUp(index)}
                    >
                      เลื่อนขึ้น
                    </Button>
                    <Button
                      size="small"
                      disabled={locked || draft.modifiers.length === 1}
                      aria-label={`เอาออก ${name}`}
                      onClick={() =>
                        set({ modifiers: draft.modifiers.filter(({ id }) => id !== item.id) })
                      }
                    >
                      เอาออก
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          {!readOnly && draft.modifiers.length < MAX_MODIFIERS && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => set({ modifiers: [...draft.modifiers, newModifier()] })}
            >
              <Icon name="plus" size={20} />
              เพิ่มตัวเลือก
            </Button>
          )}
          {draft.required && filled.length > 0 && (
            <SelectField
              label="หน้าขายเลือกไว้ให้"
              disabled={locked}
              options={filled.map(({ id, name }) => ({
                value: id,
                label: name.trim() || 'ยังไม่มีชื่อ',
              }))}
              value={defaultIdOf(draft) ?? ''}
              onChange={(defaultId) => set({ defaultId })}
            />
          )}
          {error && !archiving && !offline && <Notice tone="error">{error}</Notice>}
          <Button type="submit" variant="next" disabled={!canSave}>
            {busy ? 'กำลังบันทึก' : 'บันทึกกลุ่ม'}
          </Button>
        </form>
        {base && onArchived && (
          <Button
            variant="danger"
            disabled={!canSave}
            onClick={() => {
              setError(null);
              setArchiving(true);
            }}
          >
            เลิกใช้กลุ่มนี้
          </Button>
        )}
      </Dialog>
      {conflict && (
        <ConflictDialog
          title="มีคนแก้กลุ่มนี้ก่อนคุณบันทึก"
          rows={groupConflicts(base && groupValuesOf(base), conflict.mine, conflict.latest)}
          onKeep={() =>
            rebase(
              conflict.latest,
              mergeGroups(
                base && groupValuesOf(base),
                conflict.mine,
                groupValuesOf(conflict.latest),
              ),
            )
          }
          onDiscard={() => rebase(conflict.latest, groupValuesOf(conflict.latest))}
        />
      )}
      {archiving && base && (
        <Dialog title={`เลิกใช้กลุ่ม ${base.name}`} onClose={() => setArchiving(false)}>
          <p>
            กลุ่มนี้จะหายจาก {usedBy} เมนูและนำกลับมาไม่ได้ ส่วนบิลเดิมยังอยู่ครบ ถ้าแค่ของหมดให้กด “หมด”
            ที่ตัวเลือกนั้นแทน
          </p>
          {unsaved && <p>ค่าที่แก้ไว้ในหน้านี้จะไม่ถูกบันทึก</p>}
          {offline && <Notice icon="cloud">เน็ตหลุด เลิกใช้ได้เมื่อเน็ตกลับมา</Notice>}
          {error && !offline && <Notice tone="error">{error}</Notice>}
          <Button variant="danger" disabled={!canSave} onClick={() => archive(base)}>
            เลิกใช้
          </Button>
        </Dialog>
      )}
      {leaveDialog}
    </>
  );
}
