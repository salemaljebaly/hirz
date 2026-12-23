/**
 * The numbers of the standard that we use: OASIS Key Management
 * Interoperability Protocol 1.0 to 2.1. Whatever is not here is not spoken here.
 */
export const tags = {
  activationDate: 0x420001,
  attribute: 0x420008,
  attributeIndex: 0x420009,
  attributeName: 0x42000a,
  attributeValue: 0x42000b,
  batchCount: 0x42000d,
  batchErrorContinuationOption: 0x42000e,
  batchItem: 0x42000f,
  blockCipherMode: 0x420011,
  compromiseDate: 0x420020,
  compromiseOccurrenceDate: 0x420021,
  contactInformation: 0x420022,
  criticalityIndicator: 0x420026,
  cryptographicAlgorithm: 0x420028,
  cryptographicLength: 0x42002a,
  cryptographicParameters: 0x42002b,
  cryptographicUsageMask: 0x42002c,
  deactivationDate: 0x42002f,
  destroyDate: 0x420033,
  digest: 0x420034,
  digestValue: 0x420035,
  hashingAlgorithm: 0x420038,
  initialDate: 0x420039,
  ivCounterNonce: 0x42003d,
  keyBlock: 0x420040,
  keyCompressionType: 0x420041,
  keyFormatType: 0x420042,
  keyMaterial: 0x420043,
  keyValue: 0x420045,
  keyWrappingData: 0x420046,
  keyWrappingSpecification: 0x420047,
  lastChangeDate: 0x420048,
  link: 0x42004a,
  linkType: 0x42004b,
  linkedObjectIdentifier: 0x42004c,
  maximumItems: 0x42004f,
  maximumResponseSize: 0x420050,
  messageExtension: 0x420051,
  name: 0x420053,
  nameType: 0x420054,
  nameValue: 0x420055,
  objectGroup: 0x420056,
  objectType: 0x420057,
  offset: 0x420058,
  operation: 0x42005c,
  operationPolicyName: 0x42005d,
  protocolVersion: 0x420069,
  protocolVersionMajor: 0x42006a,
  protocolVersionMinor: 0x42006b,
  queryFunction: 0x420074,
  requestHeader: 0x420077,
  requestMessage: 0x420078,
  requestPayload: 0x420079,
  responseHeader: 0x42007a,
  responseMessage: 0x42007b,
  responsePayload: 0x42007c,
  resultMessage: 0x42007d,
  resultReason: 0x42007e,
  resultStatus: 0x42007f,
  revocationMessage: 0x420080,
  revocationReason: 0x420081,
  revocationReasonCode: 0x420082,
  serverInformation: 0x420088,
  state: 0x42008d,
  storageStatusMask: 0x42008e,
  symmetricKey: 0x42008f,
  templateAttribute: 0x420091,
  timeStamp: 0x420092,
  uniqueBatchItemId: 0x420093,
  uniqueIdentifier: 0x420094,
  validityIndicator: 0x42009b,
  vendorIdentification: 0x42009d,
  alternativeName: 0x4200bf,
  data: 0x4200c2,
  macData: 0x4200c6,
  tagLength: 0x4200ce,
  offsetItems: 0x4200d4,
  locatedItems: 0x4200d5,
  correlationValue: 0x4200d6,
  initIndicator: 0x4200d7,
  finalIndicator: 0x4200d8,
  description: 0x4200fc,
  comment: 0x4200fd,
  authenticatedEncryptionAdditionalData: 0x4200fe,
  authenticatedEncryptionTag: 0x4200ff,
  clientCorrelationValue: 0x420105,
  sensitive: 0x420120,
  extractable: 0x420122,
  attributes: 0x420125,
  attributeReference: 0x42013b,
  currentAttribute: 0x42013c,
  newAttribute: 0x42013d,
} as const;
export type Tag = keyof typeof tags;

export const operations = {
  create: 0x01,
  register: 0x03,
  rekey: 0x04,
  locate: 0x08,
  get: 0x0a,
  getAttributes: 0x0b,
  getAttributeList: 0x0c,
  addAttribute: 0x0d,
  modifyAttribute: 0x0e,
  deleteAttribute: 0x0f,
  activate: 0x12,
  revoke: 0x13,
  destroy: 0x14,
  query: 0x18,
  discoverVersions: 0x1e,
  encrypt: 0x1f,
  decrypt: 0x20,
  mac: 0x23,
  macVerify: 0x24,
  setAttribute: 0x31,
} as const;
export type Operation = keyof typeof operations;

export const symmetricKey = 2;
export const states = {
  preActive: 1,
  active: 2,
  deactivated: 3,
  compromised: 4,
  destroyed: 5,
  destroyedCompromised: 6,
} as const;
export const algorithmNumbers = { aes: 3, hmacSha256: 9, hmacSha384: 10, hmacSha512: 11 } as const;
export const links = { replacement: 0x106, replaced: 0x107 } as const;
export const gcm = 9;
export const rawFormat = 1;
export const usages = { encrypt: 4, decrypt: 8, macGenerate: 0x80, macVerify: 0x100 } as const;
export const reasons = {
  itemNotFound: 0x01,
  responseTooLarge: 0x02,
  authenticationNotSuccessful: 0x03,
  invalidMessage: 0x04,
  operationNotSupported: 0x05,
  missingData: 0x06,
  invalidField: 0x07,
  featureNotSupported: 0x08,
  cryptographicFailure: 0x0a,
  illegalOperation: 0x0b,
  permissionDenied: 0x0c,
  keyFormatTypeNotSupported: 0x10,
  keyCompressionTypeNotSupported: 0x11,
  generalFailure: 0x100,
} as const;
/** The ones that both 1.x and 2.x know, so every client can read them. */
export type Reason = keyof typeof reasons;

/** A refusal in the words of the protocol. */
export class KmipError extends Error {
  override name = "KmipError";
  constructor(
    readonly reason: Reason,
    message: string,
  ) {
    super(message);
  }
}
