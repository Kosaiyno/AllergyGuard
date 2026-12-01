import { abi, isSuccessful } from 'genlayer-js'

// GenLayer result payloads start with a one-byte result code.
const RESULT_CODE_RETURN = 0

function decodeCalldata(bytes) {
  try {
    return abi.calldata.decode(bytes)
  } catch {
    return null
  }
}

function decodeResult(result) {
  if (!result) return null

  // StudioNet transactions are decoded by the SDK when fullTransaction is set.
  if (typeof result === 'object' && result.status && result.payload) {
    if (result.status !== 'return') return null

    const { raw, readable } = result.payload

    if (Array.isArray(raw) && raw.length > 0) {
      const value = decodeCalldata(Uint8Array.from(raw))
      if (value !== null) return value
    }

    if (typeof readable === 'string') {
      try {
        return JSON.parse(readable)
      } catch {
        return null
      }
    }

    return null
  }

  // Fall back to the raw base64 payload if the SDK did not decode it.
  if (typeof result === 'string') {
    try {
      const bytes = Uint8Array.from(Buffer.from(result, 'base64'))
      if (bytes[0] !== RESULT_CODE_RETURN) return null
      return decodeCalldata(bytes.slice(1))
    } catch {
      return null
    }
  }

  return null
}

function normalizeAllergies(allergies) {
  return [...new Set(allergies.map((item) => item.trim()).filter(Boolean))]
    .sort()
    .join('\u0000')
    .toLowerCase()
}

/**
 * Reads the assessment returned by the submitted transaction itself.
 *
 * This deliberately does not use get_last_result(): that single shared slot can
 * be overwritten by another caller before this request reads it.
 */
export function resultFromReceipt(receipt, foodName, allergies) {
  const leaderReceipts = receipt?.consensus_data?.leader_receipt
  const receipts = Array.isArray(leaderReceipts)
    ? leaderReceipts
    : leaderReceipts
      ? [leaderReceipts]
      : []

  for (const entry of receipts) {
    if (entry?.execution_result && entry.execution_result !== 'SUCCESS') {
      continue
    }

    const value = decodeResult(entry?.result)
    if (value === null || value === undefined) continue

    let result = value

    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        continue
      }
    }

    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      continue
    }

    // Bind the assessment to this request, not just to the transaction.
    const resultFood =
      typeof result.food_name === 'string' ? result.food_name.trim() : ''
    const resultAllergies = Array.isArray(result.allergies_checked)
      ? result.allergies_checked.filter((item) => typeof item === 'string')
      : null

    if (resultFood !== foodName) continue
    if (
      resultAllergies === null ||
      normalizeAllergies(resultAllergies) !== normalizeAllergies(allergies)
    ) {
      continue
    }

    return result
  }

  return null
}

export async function checkFood({
  walletClient,
  contractAddress,
  foodName,
  allergies,
}) {
  const write = {
    address: contractAddress,
    functionName: 'check_food',
    args: [foodName, allergies],
  }

  const estimate = await walletClient.estimateTransactionFeesForWrite(write)
  const hash = await walletClient.writeContract({
    ...write,
    fees: {
      distribution: estimate.distribution,
      feeValue: estimate.feeValue,
    },
  })

  const receipt = await walletClient.waitForTransactionReceipt({
    hash,
    waitUntil: 'finalized',
    retries: 240,
    interval: 3000,
    fullTransaction: true,
  })

  if (!isSuccessful(receipt)) {
    const detail = [receipt.statusName, receipt.txExecutionResultName]
      .filter(Boolean)
      .join(' / ')
    throw new Error(
      `Contract execution failed${detail ? ` (${detail})` : ''}.`,
    )
  }

  const result = resultFromReceipt(receipt, foodName, allergies)

  if (!result) {
    throw new Error(
      'The transaction did not include a readable assessment for this request.',
    )
  }

  return { result, txHash: hash }
}
