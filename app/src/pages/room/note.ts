import { keccak256, stringToBytes, zeroHash, type Hex } from 'viem';

/** Spaces around the text and Windows line ends don't count, because copying often changes them. */
export const tidyNote = (text: string) => text.replace(/\r\n?/g, '\n').trim();

export const fingerprint = (text: string): Hex => {
  const tidy = tidyNote(text);
  return tidy ? keccak256(stringToBytes(tidy)) : zeroHash;
};
