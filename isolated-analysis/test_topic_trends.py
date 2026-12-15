import unittest
from topic_trends import tags,clean
class TopicTests(unittest.TestCase):
    def test_excludes_links_mentions_quotes(self):
        self.assertEqual(tags('> tournament points\nhttps://example.org/brawl <@123456789012345678>'),[])
    def test_whole_words_and_overlap(self):
        self.assertEqual(tags('brawling is checkpoint'),[])
        self.assertTrue({'competition','rewards','access'}<=set(tags('Tournament prizes for forging packs')))
    def test_courtesy_is_narrow(self):
        self.assertIn('courtesy',tags('ＧＧ!'))
        self.assertNotIn('courtesy',tags('gg, why are rewards late?'))
    def test_frozen_piece_not_client_incident(self):
        self.assertNotIn('client',tags('Icicle froze my rook'))
        self.assertIn('client',tags('the loading screen is stuck'))
if __name__=='__main__':unittest.main()
