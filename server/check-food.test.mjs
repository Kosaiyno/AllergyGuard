import assert from 'node:assert/strict'
import test from 'node:test'
import { abi } from 'genlayer-js'
import { checkFood, resultFromReceipt } from './check-food.mjs'

const ORIGINAL = {
  risk_level: 'NO_IDENTIFIED_RISK',
  ingredients: ['flour', 'milk', 'egg'],
  matched_allergens: [],
  uncertain_matches: [],
  explanation: 'No peanuts were identified in the researched recipe.',
  sources: [],
  research_source: 'TheMealDB',
  food_name: 'Pancakes',
  allergies_checked: ['peanuts'],
  check_id: 10,
}

const INTRUDER = {
  risk_level: 'HIGH_RISK',
  ingredients: ['shrimp', 'coconut milk'],
  matched_allergens: ['shellfish'],
  uncertain_matches: [],
  explanation: 'Shellfish is a listed ingredient.',
  sources: [],
  research_source: 'TheMealDB',
  food_name: 'Shrimp curry',
  allergies_checked: ['shellfish'],
  check_id: 11,
}

function encodedResult(value) {
  return Array.from(abi.calldata.encode(JSON.stringify(value)))
}

function receiptFor(value) {
  return {
    statusName: 'FINALIZED',
    txExecutionResultName: 'FINISHED_WITH_RETURN',
    consensus_data: {
      leader_receipt: [
        {
          execution_result: 'SUCCESS',
          result: {
            status: 'return',
            payload: {
              raw: encodedResult(value),
              readable: JSON.stringify(JSON.stringify(value)),
            },
          },
        },
      ],
    },
  }
}

test('returns the assessment from the submitted transaction', async () => {
  let latestResult = null
  let readCount = 0

  const walletClient = {
    estimateTransactionFeesForWrite: async () => ({
      distribution: {},
      feeValue: 0n,
    }),
    writeContract: async () => '0xoriginal',
    waitForTransactionReceipt: async () => {
      // Another caller finalizes a newer assessment after this transaction
      // finalizes but before this request would read a shared slot.
      latestResult = INTRUDER
      return receiptFor(ORIGINAL)
    },
  }

  const sharedSlotClient = {
    readContract: async () => {
      readCount += 1
      return JSON.stringify(latestResult)
    },
  }

  const { result, txHash } = await checkFood({
    walletClient,
    contractAddress: '0xcontract',
    foodName: 'Pancakes',
    allergies: ['peanuts'],
  })

  assert.equal(txHash, '0xoriginal')
  assert.equal(readCount, 0, 'must not read the shared get_last_result slot')
  assert.equal(result.food_name, 'Pancakes')
  assert.equal(result.check_id, 10)
  assert.deepEqual(result.matched_allergens, [])
  assert.notEqual(result.risk_level, INTRUDER.risk_level)
  assert.equal(
    JSON.stringify(result),
    JSON.stringify(ORIGINAL),
    'the original request received its own assessment',
  )

  // Proves the interleaving caller really did write a different assessment.
  assert.equal(
    JSON.parse(await sharedSlotClient.readContract()).food_name,
    'Shrimp curry',
  )
})

test('decodes an undecoded base64 receipt payload', () => {
  const encoded = abi.calldata.encode(JSON.stringify(ORIGINAL))
  const bytes = Uint8Array.from([0, ...encoded])
  const receipt = {
    consensus_data: {
      leader_receipt: [
        {
          execution_result: 'SUCCESS',
          result: Buffer.from(bytes).toString('base64'),
        },
      ],
    },
  }

  assert.deepEqual(
    resultFromReceipt(receipt, 'Pancakes', ['peanuts']),
    ORIGINAL,
  )
})

test('rejects a receipt for a different food or allergy profile', () => {
  const receipt = receiptFor(INTRUDER)

  assert.equal(resultFromReceipt(receipt, 'Pancakes', ['peanuts']), null)
  assert.equal(resultFromReceipt(receipt, 'Shrimp curry', ['peanuts']), null)
})

test('fails instead of falling back to a shared latest-result slot', async () => {
  const walletClient = {
    estimateTransactionFeesForWrite: async () => ({
      distribution: {},
      feeValue: 0n,
    }),
    writeContract: async () => '0xempty',
    waitForTransactionReceipt: async () => ({
      statusName: 'FINALIZED',
      txExecutionResultName: 'FINISHED_WITH_RETURN',
      consensus_data: { leader_receipt: [] },
    }),
  }

  await assert.rejects(
    checkFood({
      walletClient,
      contractAddress: '0xcontract',
      foodName: 'Pancakes',
      allergies: ['peanuts'],
    }),
    /did not include a readable assessment/,
  )
})
