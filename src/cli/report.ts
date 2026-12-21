import type { DeliveryResult } from '../alert/deliver.ts';

/**
 * Prints the outcome of a send without addresses. Returns false when something needs
 * attention: the email failed, a recipient was rejected, or an outbox file is damaged.
 * The caller then ends with an error, after everything has been saved.
 */
export function reportDelivery(delivery: DeliveryResult): boolean {
  let ok = true;
  for (const name of delivery.damaged) {
    console.error(`Outbox file is damaged and was skipped: outbox/${name}. Its alerts were NOT sent. Repair or delete the file.`);
    ok = false;
  }
  if (delivery.items === 0) {
    console.log('Outbox: nothing to send.');
    return ok;
  }
  const count = `${delivery.items} item${delivery.items === 1 ? '' : 's'}`;
  if (!delivery.sent) {
    console.error(`Email NOT sent (${delivery.error}). ${count} stay in the outbox and will be retried on the next run.`);
    return false;
  }
  console.log(`Email sent: "${delivery.subject}" (${count} from ${delivery.entries} run${delivery.entries === 1 ? '' : 's'}).`);
  if (delivery.rejected > 0) {
    console.error(
      `${delivery.rejected} recipient${delivery.rejected === 1 ? ' was' : 's were'} rejected by the mail server. ` +
        'The other recipients got the email, so it is not sent again. Check ALERT_TO.',
    );
    return false;
  }
  return ok;
}
